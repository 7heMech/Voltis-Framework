import { ColumnReferenceFactory } from "@voltis/modules/Database/Query/Expressions/Columns/ColumnReferenceFactory";
import { EncryptedColumnDefinition } from "@voltis/modules/Database/Schema/Columns/EncryptedColumnDefinition";
import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryGrammarResolver } from "@voltis/modules/Database/Query/Grammar/QueryGrammarResolver";
import { SPLICE_INTO } from "@voltis/modules/Database/Sql/SpliceProtocol";
import { SqlTypeNodeFactory } from "@voltis/modules/Database/Query/Expressions/Internal/SqlTypeNodeFactory";
import { VectorColumnDefinition } from "@voltis/modules/Database/Schema/Columns/VectorColumnDefinition";
import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { ColumnExpression } from "@voltis/modules/Database/Query/Expressions/Columns/ColumnExpression";
import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { RowOf } from "@voltis/modules/Database/Schema/Types/RowOf";
import type { SpliceSink } from "@voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlDialect } from "@voltis/modules/Database/Sql/SqlDialect";
import type { SqlSpliceable } from "@voltis/modules/Database/Sql/SpliceProtocol";
import type { TableFamilies } from "@voltis/modules/Database/Schema/Types/TableFamilies";
import type { ValuesSourceColumnNode, ValuesSourceNode } from "@voltis/modules/Database/Query/Ast/SourceNode";

/**
 * A typed `VALUES` list standing as a row source — a merge's source,
 * a join's, a `from`'s: `valuesSource('incoming', { sku: text(), qty:
 * integer() }, rows)`. The column builders give every cell its cast,
 * which is what Postgres needs to type a `VALUES` list under binds and
 * what makes an enum column compare as the enum. Every row supplies
 * every column (a `VALUES` list has no defaults); a plain value binds
 * under its column's own cast, an expression contributes its node.
 * One column object per key as an own property, like a table; the
 * `ValuesTable` type is the lens that names them.
 */
export class ValuesSource<Alias extends string, Definitions extends ColumnDefinitions> implements SqlSpliceable
{
    public declare readonly $definitions: Definitions;
    public declare readonly $row: RowOf<Definitions>;
    public declare readonly $families: TableFamilies<Definitions>;
    public declare readonly $free: never;

    public readonly $alias: Alias;
    public readonly $columns: readonly ColumnExpression[];

    /** A values list leaves nothing for an outer query to resolve. */
    public readonly $freeAliases: readonly string[] = [];

    private readonly $columnNodes: readonly ValuesSourceColumnNode[];
    private readonly $rows: readonly (readonly ExpressionNode[])[];

    public constructor(alias: Alias, definitions: Definitions, rows: readonly RowOf<Definitions>[])
    {
        if (alias.length === 0 || alias.includes("\0"))
        {
            throw new QueryBuildError("a values source alias must be a non-empty name without NUL characters");
        }

        if (alias === "__proto__")
        {
            throw new QueryBuildError("a values source alias cannot be '__proto__' — as a row key it would set the prototype, not a property");
        }

        const propertyNames = Object.keys(definitions);

        if (propertyNames.length === 0)
        {
            throw new QueryBuildError(`a values source needs at least one column — '${alias}' declares none`);
        }

        if (rows.length === 0)
        {
            throw new QueryBuildError(`a values source needs at least one row — '${alias}' has none`);
        }

        const columns: ColumnExpression[] = [];
        const columnNodes: ValuesSourceColumnNode[] = [];

        for (const propertyName of propertyNames)
        {
            if (propertyName.length === 0 || propertyName.startsWith("$") || propertyName.includes("\0"))
            {
                throw new QueryBuildError(
                    `a values source column needs a non-empty name without a '$' prefix or NUL characters — received '${propertyName}'`
                );
            }

            if (propertyName === "__proto__")
            {
                throw new QueryBuildError("a values source column cannot be '__proto__' — as a row key it would set the prototype, not a property");
            }

            const definition = definitions[propertyName];

            // A values list is bound as written and never crosses the
            // execution boundary as a column's value.
            if (definition instanceof EncryptedColumnDefinition)
            {
                throw new QueryBuildError(
                    `a values source cannot declare an encrypted column — '${propertyName}' of '${alias}' would bind its rows in the ` +
                    "clear; keep plaintext out of a values source and insert it with values() instead"
                );
            }

            if (definition.isGenerated)
            {
                throw new QueryBuildError(
                    `a values source cannot declare a generated column — '${propertyName}' of '${alias}' would be computed by a table, and a ` +
                    "values list has no table; declare it as a plain column"
                );
            }

            const column = ColumnReferenceFactory.create(
                { tableAlias: alias, propertyName, columnName: propertyName },
                definition,
                // A values list is no declared table; an encrypted
                // column is refused above, so no purpose is derived here.
                { schemaName: null, tableName: alias }
            );

            columns.push(column);
            columnNodes.push({
                name: propertyName,
                type: SqlTypeNodeFactory.forDefinition(definition),
                family: definition.family,
                decode: definition.declaredDecode,
                ...(definition instanceof VectorColumnDefinition ? { dimensions: definition.dimensions } : {}),
            });
            Object.defineProperty(
                this, 
                propertyName, 
                { value: column, enumerable: true, writable: false, configurable: false }
            );
        }

        this.$alias = alias;
        this.$columns = columns;
        this.$columnNodes = columnNodes;
        this.$rows = rows.map((row, rowIndex) => propertyNames.map((propertyName, columnIndex) =>
        {
            const value = (row as Record<string, unknown>)[propertyName];

            if (value === undefined)
            {
                throw new QueryBuildError(
                    `row ${rowIndex + 1} of values source '${alias}' has no value for '${propertyName}' — every row supplies ` +
                    "every column; bind null for NULL"
                );
            }

            return Expression.valueNodeFor(columns[columnIndex], value);
        }));
    }

    public $toSourceNode(): ValuesSourceNode
    {
        return { kind: "values", alias: this.$alias, columns: this.$columnNodes, rows: this.$rows };
    }

    public [SPLICE_INTO](sink: SpliceSink, dialect: SqlDialect): void
    {
        QueryGrammarResolver.resolve(dialect).spliceSource(this.$toSourceNode(), sink);
    }
}
