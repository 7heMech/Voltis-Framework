import { ColumnOwnership } from "#voltis/modules/Database/Schema/ColumnOwnership";
import { ColumnReferenceFactory } from "#voltis/modules/Database/Query/Expressions/Columns/ColumnReferenceFactory";
import { ColumnSet } from "#voltis/modules/Database/Schema/ColumnSet";
import { EncryptedColumnDefinition } from "#voltis/modules/Database/Schema/Columns/EncryptedColumnDefinition";
import { VectorColumnDefinition } from "#voltis/modules/Database/Schema/Columns/VectorColumnDefinition";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryGrammarResolver } from "#voltis/modules/Database/Query/Grammar/QueryGrammarResolver";
import { SPLICE_INTO } from "#voltis/modules/Database/Sql/SpliceProtocol";
import type { ColumnDefinitions } from "#voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { ColumnExpression } from "#voltis/modules/Database/Query/Expressions/Columns/ColumnExpression";
import type { InsertOf } from "#voltis/modules/Database/Schema/Types/InsertOf";
import type { RowOf } from "#voltis/modules/Database/Schema/Types/RowOf";
import type { SpliceSink } from "#voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlDialect } from "#voltis/modules/Database/Sql/SqlDialect";
import type { SqlSpliceable } from "#voltis/modules/Database/Sql/SpliceProtocol";
import type { TableDefinition } from "#voltis/modules/Database/Schema/TableDefinition";
import type { TableFamilies } from "#voltis/modules/Database/Schema/Types/TableFamilies";
import type { TableSourceNode } from "#voltis/modules/Database/Query/Ast/SourceNode";
import type { UpdateOf } from "#voltis/modules/Database/Schema/Types/UpdateOf";

/**
 * What `table()` returns at runtime: one column object per declared
 * property as an OWN property (so `users.email` is the column), plus
 * the `$`-prefixed metadata that can never collide with a column name
 * (declaration refuses `$`-prefixed properties). `alias()` builds a
 * second reference over the same definition under another alias —
 * aliases are query-local, the table name is unchanged. The `Table`
 * type is the lens that names the column properties; `table()`
 * performs that ONE cast.
 *
 * A table reference implements the splice protocol: interpolated into
 * a tagged template it writes its escaped, schema-qualified name —
 * `as "alias"` when aliased — through the dialect's grammar, the same
 * text the grammar emits for it in a `from` clause.
 */
export class TableReference<Alias extends string, Definitions extends ColumnDefinitions> implements SqlSpliceable
{
    public declare readonly $definitions: Definitions;
    public declare readonly $row: RowOf<Definitions>;
    public declare readonly $families: TableFamilies<Definitions>;
    public declare readonly $insert: InsertOf<Definitions>;
    public declare readonly $update: UpdateOf<Definitions>;
    public declare readonly $free: never;

    public readonly $definition: TableDefinition;
    public readonly $name: string;
    public readonly $alias: Alias;
    public readonly $columns: readonly ColumnExpression[];
    public readonly $primaryKey: readonly ColumnExpression[];

    /** The runtime twin of `$free`: a declared table leaves no reference for an outer query to resolve. */
    public readonly $freeAliases: readonly string[] = [];

    /** `$`-prefixed like the metadata: the column properties own the plain namespace, so no declared property can clobber it. */
    private readonly $columnsByProperty: ReadonlyMap<string, ColumnExpression>;

    public constructor(definition: TableDefinition, alias: Alias)
    {
        if (alias.length === 0 || alias.includes("\0"))
        {
            throw new QueryBuildError("a table alias must be a non-empty name without NUL characters");
        }

        // A source alias is a nested row's key; refused here, at the call, rather than by the assembler's backstop after the statement ran.
        if (alias === "__proto__")
        {
            throw new QueryBuildError("a table alias cannot be '__proto__' — as a row key it would set the prototype, not a property");
        }

        this.$definition = definition;
        this.$name = definition.name;
        this.$alias = alias;

        const columnsByProperty = new Map<string, ColumnExpression>();

        for (const column of definition.columns)
        {
            const reference = ColumnReferenceFactory.create(
                { tableAlias: alias, propertyName: column.propertyName, columnName: column.columnName },
                column.definition,
                { schemaName: definition.schema, tableName: definition.name }
            );

            columnsByProperty.set(column.propertyName, reference);
            // Stored erased, as the schema registry stores references: `$except`'s constraint makes the generics invariant.
            ColumnOwnership.record(reference, this as unknown as TableReference<string, ColumnDefinitions>);
            Object.defineProperty(this, column.propertyName, { value: reference, enumerable: true, writable: false, configurable: false });
        }

        this.$columnsByProperty = columnsByProperty;
        this.$columns = [...columnsByProperty.values()];
        this.$primaryKey = definition.primaryKey.map((propertyName) => this.$column(propertyName));
    }

    /** Programmatic access to one column by its property name. */
    public $column(propertyName: keyof Definitions & string): ColumnExpression
    {
        const column = this.$columnsByProperty.get(propertyName);

        if (column === undefined)
        {
            throw new QueryBuildError(`table '${this.$name}' (as '${this.$alias}') declares no column '${propertyName}'`);
        }

        return column;
    }

    /** Every column of this table except the listed ones — only this table's own columns are accepted. */
    public $except<Excluded extends readonly { readonly $table: Alias; readonly $column: keyof Definitions & string }[]>(
        ...excluded: Excluded
    ): ColumnSet<Alias, Omit<Definitions, Excluded[number]["$column"]>>
    {
        const excludedProperties = new Set<string>();

        for (const column of excluded)
        {
            if (column.$table !== this.$alias)
            {
                throw new QueryBuildError(
                    `$except() on '${this.$alias}' only accepts its own columns — received a column of '${column.$table}'`
                );
            }

            excludedProperties.add(column.$column);
        }

        return new ColumnSet(
            this.$alias,
            this.$columns.filter((column) => excludedProperties.has(column.$column) === false)
        );
    }

    public [SPLICE_INTO](sink: SpliceSink, dialect: SqlDialect): void
    {
        QueryGrammarResolver.resolve(dialect).spliceSource(this.$toSourceNode(), sink);
    }

    public $toSourceNode(): TableSourceNode
    {
        return {
            kind: "table",
            name: this.$name,
            schema: this.$definition.schema,
            alias: this.$alias,
            columns: this.$definition.columns.map((column) => ({
                property: column.propertyName,
                column: column.columnName,
                family: column.definition.family,
                decode: column.definition.declaredDecode,
                ...(column.definition instanceof EncryptedColumnDefinition
                    ? { encryption: column.definition.encryptionFor({ schemaName: this.$definition.schema, tableName: this.$name }, column.columnName) }
                    : {}),
                ...(column.definition instanceof VectorColumnDefinition ? { dimensions: column.definition.dimensions } : {}),
            })),
            primaryKey: this.$definition.primaryKey,
            ...(this.$definition.softDeleteColumn === null ? {} : { softDeleteColumn: this.$definition.softDeleteColumn }),
        };
    }
}
