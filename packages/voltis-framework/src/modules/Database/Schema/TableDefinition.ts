import { ColumnNaming } from "@voltis/modules/Database/Types/ColumnNaming";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { ResolvedColumn } from "@voltis/modules/Database/Schema/Types/ResolvedColumn";
import type { TableDeclarationOptions } from "@voltis/modules/Database/Schema/Types/TableDeclarationOptions";

/**
 * A table declaration after every check has run: the name, the
 * optional schema, the naming rule applied ONCE to every property, the
 * resolved columns in declaration order, and the primary key. Every
 * table-level fail-loud check lives here, at declaration —
 * module load — never at first use.
 */
export class TableDefinition
{
    public readonly name: string;
    public readonly schema: string | null;
    public readonly columnNaming: ColumnNaming;
    public readonly columns: readonly ResolvedColumn[];
    public readonly primaryKey: readonly string[];

    private readonly columnsByProperty: ReadonlyMap<string, ResolvedColumn>;

    public constructor(name: string, definitions: ColumnDefinitions, options: TableDeclarationOptions = {})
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

        this.name = name;
        this.schema = options.schema ?? null;
        this.columnNaming = options.columnNaming ?? ColumnNaming.SnakeCase;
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
