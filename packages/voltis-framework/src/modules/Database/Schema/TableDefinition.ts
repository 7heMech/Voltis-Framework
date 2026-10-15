import { ColumnNaming } from "@voltis/modules/Database/Types/ColumnNaming";
import { ConstraintNameFactory } from "@voltis/modules/Database/Schema/Constraints/ConstraintNameFactory";
import { IndexMethod } from "@voltis/modules/Database/Types/IndexMethod";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { ResolvedColumn } from "@voltis/modules/Database/Schema/Types/ResolvedColumn";
import type { ResolvedCheckConstraint } from "@voltis/modules/Database/Schema/Types/ResolvedCheckConstraint";
import type { ResolvedForeignKey } from "@voltis/modules/Database/Schema/Types/ResolvedForeignKey";
import type { ResolvedIndex } from "@voltis/modules/Database/Schema/Types/ResolvedIndex";
import type { ResolvedUniqueConstraint } from "@voltis/modules/Database/Schema/Types/ResolvedUniqueConstraint";
import type { SoftDeleteColumns } from "@voltis/modules/Database/Schema/Types/SoftDeleteColumns";
import type { TableConstraints } from "@voltis/modules/Database/Schema/Types/TableConstraints";
import type { TableDeclarationOptions } from "@voltis/modules/Database/Schema/Types/TableDeclarationOptions";

/**
 * A table declaration after every check has run: the name, the
 * optional schema, the naming rule applied ONCE to every property, the
 * resolved columns in declaration order, the primary key, and every
 * index and constraint — the ones lifted from the columns' own
 * `unique()`, `index()` and `references()` plus the table-level ones
 * `table()` resolved — each under a name within the identifier limit
 * and distinct from every other. Every table-level fail-loud check
 * lives here, at declaration — module load — never at first use.
 */
export class TableDefinition
{
    /**
     * The table-level constraint set of a table declared without any
     * callback: four empty lists. Only the table level is empty here —
     * the constraints lifted from the columns' own `unique()`, `index()`
     * and `references()` are computed by the constructor regardless.
     */
    private static readonly EMPTY_TABLE_LEVEL_CONSTRAINTS: TableConstraints = {
        indexes: [],
        uniqueConstraints: [],
        checkConstraints: [],
        foreignKeys: [],
    };

    /** The column `softDeletes: true` means: the one `softDeletes()` declares. */
    private static readonly CONVENTIONAL_SOFT_DELETE_COLUMN: keyof SoftDeleteColumns = "deletedAt";

    public readonly name: string;
    public readonly schema: string | null;
    public readonly columnNaming: ColumnNaming;
    public readonly columns: readonly ResolvedColumn[];
    public readonly primaryKey: readonly string[];

    /** `<table>_pkey` when a primary key is declared, `null` when none is. */
    public readonly primaryKeyName: string | null;

    /**
     * The property of the column whose non-null value marks a row
     * retired, when the `softDeletes` option is set — `deletedAt` for
     * `true`, or the column it names; `null` when the table keeps every
     * row live.
     */
    public readonly softDeleteColumn: string | null;
    public readonly comment: string | null;

    /**
     * The connection the table is declared on. The query builder does
     * not route by it — addressing a connection stays `db(name)` — but
     * the database validation rules read it to choose the connection
     * their checks run on.
     */
    public readonly connection: string | null;
    public readonly indexes: readonly ResolvedIndex[];
    public readonly uniqueConstraints: readonly ResolvedUniqueConstraint[];
    public readonly checkConstraints: readonly ResolvedCheckConstraint[];
    public readonly foreignKeys: readonly ResolvedForeignKey[];

    private readonly definitions: ColumnDefinitions;
    private readonly options: TableDeclarationOptions;
    private readonly columnsByProperty: ReadonlyMap<string, ResolvedColumn>;

    public constructor(
        name: string,
        definitions: ColumnDefinitions,
        options: TableDeclarationOptions = {},
        tableLevelConstraints: TableConstraints = TableDefinition.EMPTY_TABLE_LEVEL_CONSTRAINTS
    )
    {
        TableDefinition.requireName(name, "table name", name);

        // The table name is its default source alias, and a source alias is a nested row's key.
        if (name === "__proto__")
        {
            throw new SchemaDefinitionError(`a table name cannot be '__proto__' — ${"as a row key it would set the prototype, not a property"}`, { tableName: name, columnName: null });
        }

        if (options.schema !== undefined)
        {
            TableDefinition.requireName(options.schema, "schema name", name);
        }

        if (options.comment !== undefined && (options.comment.length === 0 || options.comment.includes("\0")))
        {
            throw new SchemaDefinitionError("a table comment must be non-empty without NUL characters", { tableName: name, columnName: null });
        }

        if (options.connection !== undefined)
        {
            TableDefinition.requireName(options.connection, "connection name", name);
        }

        this.name = name;
        this.definitions = definitions;
        this.options = options;
        this.schema = options.schema ?? null;
        this.columnNaming = options.columnNaming ?? ColumnNaming.SnakeCase;
        this.comment = options.comment ?? null;
        this.connection = options.connection ?? null;
        this.columns = this.resolveColumns(definitions);

        if (this.columns.length === 0)
        {
            throw new SchemaDefinitionError(
                "a table needs at least one column — a select over it would have nothing to project",
                { tableName: this.name, columnName: null }
            );
        }

        this.columnsByProperty = new Map(this.columns.map((column) => [column.propertyName, column]));
        this.primaryKey = this.resolvePrimaryKey(options.primaryKey);
        this.primaryKeyName = this.primaryKey.length === 0 ? null : ConstraintNameFactory.primaryKey(this.name);
        this.softDeleteColumn = this.resolveSoftDeleteColumn(options.softDeletes);

        // "Lifted" constraints are the ones a column declared on itself —
        // `text().unique()`, `.index()`, `.references(...)` — raised to the
        // table level so the table holds every index and constraint in one
        // place, under the same names Postgres would give them. They come
        // first, then whatever the `table()` callbacks declared.
        const lifted = this.liftColumnConstraints();
        this.indexes = [...lifted.indexes, ...tableLevelConstraints.indexes];
        this.uniqueConstraints = [...lifted.uniqueConstraints, ...tableLevelConstraints.uniqueConstraints];
        this.checkConstraints = [...lifted.checkConstraints, ...tableLevelConstraints.checkConstraints];
        this.foreignKeys = [...lifted.foreignKeys, ...tableLevelConstraints.foreignKeys];
        this.requireDistinctConstraintNames(new Set([
            ...lifted.indexes.map((index) => index.name),
            ...lifted.uniqueConstraints.map((constraint) => constraint.name),
            ...lifted.foreignKeys.map((foreignKey) => foreignKey.name),
        ]));
    }

    public column(propertyName: string): ResolvedColumn
    {
        const column = this.columnsByProperty.get(propertyName);

        if (column === undefined)
        {
            throw new QueryBuildError(`table '${this.name}' declares no column '${propertyName}'`);
        }

        return column;
    }

    public hasColumn(propertyName: string): boolean
    {
        return this.columnsByProperty.has(propertyName);
    }

    /** A NEW definition over the same declarations, carrying the table-level constraints `table()` resolved against the provisional reference. */
    public withConstraints(tableLevelConstraints: TableConstraints): TableDefinition
    {
        return new TableDefinition(this.name, this.definitions, this.options, tableLevelConstraints);
    }

    /**
     * The documented, predictable property-to-column normalisation:
     * `createdAt` → `created_at`, `userID` → `user_id`, `address2Line`
     * → `address2_line`. Applied once, here, and recorded.
     */
    public static toSnakeCase(propertyName: string): string
    {
        return propertyName
            .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
            .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
            .toLowerCase();
    }

    private resolveColumns(definitions: ColumnDefinitions): readonly ResolvedColumn[]
    {
        const resolved: ResolvedColumn[] = [];
        const propertiesByColumnName = new Map<string, string>();

        for (const [propertyName, definition] of Object.entries(definitions))
        {
            if (propertyName.length === 0 || propertyName.includes("\0"))
            {
                throw new SchemaDefinitionError(
                    "a column property must be a non-empty name without NUL characters",
                    { tableName: this.name, columnName: propertyName }
                );
            }

            if (propertyName.startsWith("$"))
            {
                throw new SchemaDefinitionError(
                    "a column property may not start with '$' — the prefix is reserved for the table's metadata",
                    { tableName: this.name, columnName: propertyName }
                );
            }

            if (propertyName === "__proto__")
            {
                throw new SchemaDefinitionError(
                    `a column property cannot be '__proto__' — ${"as a row key it would set the prototype, not a property"}`,
                    { tableName: this.name, columnName: propertyName }
                );
            }

            const columnName = definition.columnName ?? this.applyNamingRule(propertyName);

            if (columnName.length === 0 || columnName.includes("\0"))
            {
                throw new SchemaDefinitionError(
                    "a column name must be a non-empty identifier without NUL characters",
                    { tableName: this.name, columnName: propertyName }
                );
            }

            const clashingProperty = propertiesByColumnName.get(columnName);

            if (clashingProperty !== undefined)
            {
                throw new SchemaDefinitionError(
                    `properties '${clashingProperty}' and '${propertyName}' both map to the column '${columnName}'`,
                    { tableName: this.name, columnName: propertyName }
                );
            }

            propertiesByColumnName.set(columnName, propertyName);
            resolved.push({ propertyName, columnName, definition });
        }

        return resolved;
    }

    /**
     * The `softDeletes` setting, checked against the column it means:
     * `true` means `deletedAt`, the column `softDeletes()` declares, and
     * a string names a column declared another way. The column must be
     * declared, nullable (a live row holds `null`), and a `timestamptz`
     * (it records the instant the row was retired).
     */
    private resolveSoftDeleteColumn(declaredSetting: true | string | undefined): string | null
    {
        if (declaredSetting === undefined)
        {
            return null;
        }

        if (declaredSetting !== true && typeof declaredSetting !== "string")
        {
            throw new SchemaDefinitionError(
                "the softDeletes setting takes true, for the deletedAt column softDeletes() declares, or the property " +
                "name of the column that marks a row retired",
                { tableName: this.name, columnName: null }
            );
        }

        const columnPropertyName = declaredSetting === true ? TableDefinition.CONVENTIONAL_SOFT_DELETE_COLUMN : declaredSetting;
        const column = this.columnsByProperty.get(columnPropertyName);

        if (column === undefined)
        {
            throw new SchemaDefinitionError(
                declaredSetting === true
                    ? "the softDeletes setting is true, which means the deletedAt column softDeletes() declares, and no " +
                      "deletedAt column is declared; spread ...softDeletes() into the columns, or name the column that " +
                      "marks a row retired"
                    : `the softDeletes setting names '${columnPropertyName}', which is not a declared column`,
                { tableName: this.name, columnName: columnPropertyName }
            );
        }

        if (column.definition.isNullable === false)
        {
            throw new SchemaDefinitionError(
                "the softDeletes column must be nullable — a live row holds null in it; declare it as " +
                "softDeletes() does, timestamptz(3).nullable()",
                { tableName: this.name, columnName: columnPropertyName }
            );
        }

        if (column.definition.sqlType !== "timestamptz")
        {
            throw new SchemaDefinitionError(
                "the softDeletes column must be a timestamptz — it records the instant the row was retired; declare it " +
                "as softDeletes() does, timestamptz(3).nullable()",
                { tableName: this.name, columnName: columnPropertyName }
            );
        }

        return columnPropertyName;
    }

    private resolvePrimaryKey(declaredKey: readonly string[] | undefined): readonly string[]
    {
        const flaggedColumns = this.columns.filter((column) => column.definition.isPrimary).map((column) => column.propertyName);

        if (declaredKey === undefined)
        {
            return flaggedColumns;
        }

        if (flaggedColumns.length > 0)
        {
            throw new SchemaDefinitionError(
                "declare the primary key once — either .primaryKey() on a column or the primaryKey setting, not both",
                { tableName: this.name, columnName: null }
            );
        }

        if (declaredKey.length === 0)
        {
            throw new SchemaDefinitionError("the primaryKey setting needs at least one column", { tableName: this.name, columnName: null });
        }

        for (const propertyName of declaredKey)
        {
            if (this.columnsByProperty.has(propertyName) === false)
            {
                throw new SchemaDefinitionError(
                    `the primaryKey setting names '${propertyName}', which is not a declared column`,
                    { tableName: this.name, columnName: propertyName }
                );
            }
        }

        if (new Set(declaredKey).size !== declaredKey.length)
        {
            throw new SchemaDefinitionError("the primaryKey setting names a column twice", { tableName: this.name, columnName: null });
        }

        return declaredKey;
    }

    /** A column's own `unique()`, `index()` and `references()` become the table's constraints, named by the same convention as the table-level ones. */
    private liftColumnConstraints(): TableConstraints
    {
        const indexes: ResolvedIndex[] = [];
        const uniqueConstraints: ResolvedUniqueConstraint[] = [];
        const foreignKeys: ResolvedForeignKey[] = [];

        for (const { propertyName, columnName, definition } of this.columns)
        {
            const column = { propertyName, columnName };

            if (definition.isUnique)
            {
                uniqueConstraints.push({ name: ConstraintNameFactory.uniqueOnColumn(this.name, columnName), columns: [column], nullsAreNotDistinct: false });
            }

            if (definition.isIndexed)
            {
                indexes.push({
                    name: ConstraintNameFactory.indexOnColumn(this.name, columnName),
                    items: [{ expression: { kind: "column", table: this.name, column: columnName, property: propertyName }, direction: null, nulls: null }],
                    isUnique: false,
                    method: IndexMethod.Btree,
                    condition: null,
                    includedColumns: [],
                });
            }

            if (definition.reference !== null)
            {
                const reference = definition.reference;

                foreignKeys.push({
                    name: ConstraintNameFactory.foreignKeyOnColumn(this.name, columnName),
                    columns: [column],
                    target: () => [reference.target()],
                    onDelete: reference.onDelete,
                    onUpdate: reference.onUpdate,
                    deferrable: reference.deferrable,
                });
            }
        }

        return { indexes, uniqueConstraints, checkConstraints: [], foreignKeys };
    }

    /**
     * One namespace for every index and constraint of the table, the
     * primary key included — two declarations resolving to one name would
     * be one object to Postgres. The remedy names the column-level fact
     * when one is involved, since that is the declaration the reader is
     * least likely to have in view.
     */
    private requireDistinctConstraintNames(liftedNames: ReadonlySet<string>): void
    {
        const names = [
            ...(this.primaryKeyName === null ? [] : [this.primaryKeyName]),
            ...this.indexes.map((index) => index.name),
            ...this.uniqueConstraints.map((constraint) => constraint.name),
            ...this.checkConstraints.map((constraint) => constraint.name),
            ...this.foreignKeys.map((foreignKey) => foreignKey.name),
        ];
        const seen = new Set<string>();

        for (const name of names)
        {
            if (seen.has(name))
            {
                const remedy = liftedNames.has(name)
                    ? "a column's own unique()/index()/references() already declares one; drop one of the two or name one explicitly with .name('…')"
                    : "drop one of the two, or give one a different name";

                throw new SchemaDefinitionError(
                    `two indexes or constraints on '${this.name}' resolve to the name '${name}' — ${remedy}`,
                    { tableName: this.name, columnName: null }
                );
            }

            seen.add(name);
        }
    }

    private applyNamingRule(propertyName: string): string
    {
        return this.columnNaming === ColumnNaming.AsIs ? propertyName : TableDefinition.toSnakeCase(propertyName);
    }

    private static requireName(value: string, what: string, tableName: string): void
    {
        if (value.length === 0 || value.includes("\0"))
        {
            throw new SchemaDefinitionError(
                `a ${what} must be a non-empty identifier without NUL characters`,
                { tableName, columnName: null }
            );
        }
    }
}
