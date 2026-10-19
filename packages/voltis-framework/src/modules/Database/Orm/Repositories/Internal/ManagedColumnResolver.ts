import { RepositoryDefinitionError } from "@voltis/modules/Database/Errors/RepositoryDefinitionError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { ManagedColumns } from "@voltis/modules/Database/Orm/Types/ManagedColumns";
import type { RepositoryTimestamps } from "@voltis/modules/Database/Orm/Types/RepositoryTimestamps";
import { ColumnOwnership } from "@voltis/modules/Database/Schema/ColumnOwnership";
import type { ResolvedColumn } from "@voltis/modules/Database/Schema/Types/ResolvedColumn";

/** A column reference as a repository declares it: `posts.version`. */
type DeclaredColumn = { readonly $column: string };

/** The two columns a repository's timestamps stamp, by property name. */
type TimestampColumns = { readonly createdAt: string; readonly updatedAt: string };

/**
 * Works out the columns a repository's commits write themselves — its
 * `versionColumn`, its `timestamps` and its table's soft-delete column
 * — and checks each against the table's declaration, so a setting that
 * cannot work is refused with `RepositoryDefinitionError`, naming the
 * column and the fix, when the repository is first used:
 *
 * - a version column that is not one of the table's own, not a NOT NULL
 *   integer, part of the primary key, generated, or left without a
 *   value by an INSERT;
 * - `timestamps = true` on a table without `createdAt` and `updatedAt`
 *   columns, a named timestamp column of another table, and a timestamp
 *   column that is not a `timestamptz`, or is generated;
 * - one column managed twice;
 * - a setting a cast or plain JavaScript put past its type: `timestamps`
 *   that is not `false`, `true` or an object with exactly the keys
 *   `createdAt` and `updatedAt`, and a version or named timestamp column
 *   that is not a column at all — a column's name as a string, say.
 */
export class ManagedColumnResolver
{
    public static readonly displayName: string = "ManagedColumnResolver";

    /** The column types a version counts in: the integers. */
    private static readonly VERSION_SQL_TYPES: ReadonlySet<string> = new Set(["int2", "int4", "int8", "serial", "bigserial"]);

    /** The columns `timestamps = true` stamps: the ones `timestamps()` declares. */
    private static readonly CONVENTIONAL_TIMESTAMP_COLUMNS: TimestampColumns = { createdAt: "createdAt", updatedAt: "updatedAt" };

    private readonly repositoryName: string;
    private readonly table: AnyTable;

    private constructor(repositoryName: string, table: AnyTable)
    {
        this.repositoryName = repositoryName;
        this.table = table;
    }

    /** The columns a commit writes itself for a repository's objects. */
    public static forRepository(
        repositoryName: string,
        table: AnyTable,
        timestamps: RepositoryTimestamps<AnyTable>,
        versionColumn: DeclaredColumn | null
    ): ManagedColumns
    {
        const resolver = new ManagedColumnResolver(repositoryName, table);
        const timestampColumns = resolver.resolveTimestamps(timestamps);
        const managedColumns: ManagedColumns = {
            version: versionColumn === null
                ? null
                : { columnPropertyName: resolver.resolveVersion(versionColumn), repositoryName: repositoryName },
            createdAt: timestampColumns?.createdAt ?? null,
            updatedAt: timestampColumns?.updatedAt ?? null,
            softDelete: table.$definition.softDeleteColumn,
        };

        resolver.requireEachManagedOnce(managedColumns);

        return managedColumns;
    }

    /**
     * The columns a commit writes itself for rows no repository declared
     * anything for — the rows a relation loads, and an aggregate's parts:
     * only the soft-delete column of a table with the `softDeletes`
     * option.
     */
    public static forTable(table: AnyTable): ManagedColumns
    {
        return { version: null, createdAt: null, updatedAt: null, softDelete: table.$definition.softDeleteColumn };
    }

    /**
     * The version column's property name, once it is found to be one of
     * the table's own NOT NULL integer columns, outside the primary key,
     * not generated, since every UPDATE writes it, and filled by the
     * database when an INSERT leaves it out — a default, or the sequence
     * behind `serial()` — since that is the version a new row starts at.
     */
    private resolveVersion(versionColumn: DeclaredColumn): string
    {
        const column = this.requireOwnColumn(versionColumn, "versionColumn");
        const problem = this.versionProblemOf(column);

        if (problem !== null)
        {
            throw new RepositoryDefinitionError(
                this.repositoryName,
                `its versionColumn '${column.propertyName}' ${problem}. Declare the version as a NOT NULL ` +
                `integer column with a default, such as integer().default(1).`
            );
        }

        return column.propertyName;
    }

    /** Why a column cannot hold the version, or `null` when it can. */
    private versionProblemOf(column: ResolvedColumn): string | null
    {
        const definition = column.definition;

        if (definition.isNullable)
        {
            return "is nullable, and a version must hold a number on every row";
        }

        if (ManagedColumnResolver.VERSION_SQL_TYPES.has(definition.sqlType) === false)
        {
            return `is a ${definition.sqlType}, and a version counts in an integer`;
        }

        if (this.table.$definition.primaryKey.includes(column.propertyName))
        {
            return "is part of the primary key, which never changes, and every UPDATE moves the version";
        }

        if (definition.isGenerated)
        {
            return "is generated, so the database computes it, and every UPDATE writes the version";
        }

        if (definition.isFilledByDatabase === false)
        {
            return "has no default, and an INSERT leaves the version to the database";
        }

        return null;
    }

    /**
     * The columns `timestamps` stamps, or `null` for `false`: the
     * conventional `createdAt` and `updatedAt` for `true`, or the two it
     * names, each a `timestamptz` of the table's own that is not
     * generated.
     */
    private resolveTimestamps(timestamps: RepositoryTimestamps<AnyTable>): TimestampColumns | null
    {
        if (timestamps === false)
        {
            // `false`, the default: nothing is stamped, and forRepository reads
            // null as neither createdAt nor updatedAt being managed.
            return null;
        }

        if (timestamps === true)
        {
            const conventional = ManagedColumnResolver.CONVENTIONAL_TIMESTAMP_COLUMNS;
            const missingColumns = [conventional.createdAt, conventional.updatedAt]
                .filter((columnPropertyName) => this.table.$definition.hasColumn(columnPropertyName) === false);

            if (missingColumns.length > 0)
            {
                throw new RepositoryDefinitionError(
                    this.repositoryName,
                    `its timestamps = true stamps the createdAt and updatedAt columns, and table '${this.tableName}' ` +
                    `declares no ${missingColumns.map((columnPropertyName) => `'${columnPropertyName}'`).join(" or ")}. ` +
                    `Spread ...timestamps() into its columns, or name the two columns to stamp.`
                );
            }

            // `true`: both conventional columns exist, or the refusal above has
            // thrown, so what is left is checking each is a timestamptz the
            // database does not generate. Returning here also keeps `true` from
            // falling through to the named-columns form below.
            return {
                createdAt: this.requireTimestampColumn(this.table.$definition.column(conventional.createdAt), "timestamps"),
                updatedAt: this.requireTimestampColumn(this.table.$definition.column(conventional.updatedAt), "timestamps"),
            };
        }

        if (ManagedColumnResolver.isTimestampsObjectForm(timestamps) === false)
        {
            throw new RepositoryDefinitionError(
                this.repositoryName,
                `its timestamps is none of the forms it takes: false, true, or an object with exactly the keys ` +
                `createdAt and updatedAt, each naming a column of its table '${this.tableName}'.`
            );
        }

        // The object form, for timestamp columns not called createdAt and
        // updatedAt: the repository names the two to stamp instead, such as
        // { createdAt: events.publishedAt, updatedAt: events.editedAt }.
        // Each must be a column of this table, and a timestamptz the
        // database does not generate.
        return {
            createdAt: this.requireTimestampColumn(this.requireOwnColumn(timestamps.createdAt, "timestamps.createdAt"), "timestamps.createdAt"),
            updatedAt: this.requireTimestampColumn(this.requireOwnColumn(timestamps.updatedAt, "timestamps.updatedAt"), "timestamps.updatedAt"),
        };
    }

    /** A timestamp column's property name, refused unless it is a `timestamptz` the application writes. */
    private requireTimestampColumn(column: ResolvedColumn, setting: string): string
    {
        const definition = column.definition;
        let problem: string | null = null;

        if (definition.sqlType !== "timestamptz")
        {
            problem = `is a ${definition.sqlType}, and a stamped time is an instant`;
        }
        else if (definition.isGenerated)
        {
            problem = "is generated, so the database computes it, and a commit writes it";
        }

        if (problem !== null)
        {
            throw new RepositoryDefinitionError(
                this.repositoryName,
                `the column '${column.propertyName}' its ${setting} stamps ${problem}. Declare it as ` +
                `timestamps() does, timestamptz(3).default(now()).`
            );
        }

        return column.propertyName;
    }

    /**
     * The table's own column a setting names, refused when it is not a
     * column at all, or is another table's.
     */
    private requireOwnColumn(declaredColumn: DeclaredColumn, setting: string): ResolvedColumn
    {
        if (ManagedColumnResolver.isColumnReference(declaredColumn) === false)
        {
            throw new RepositoryDefinitionError(
                this.repositoryName,
                `its ${setting} is not a column: name one of the columns of its own table '${this.tableName}', ` +
                `written as ${this.table.$alias}.<column>, rather than a column's name or any other value.`
            );
        }

        if (ColumnOwnership.ownerOf(declaredColumn)?.$definition !== this.table.$definition)
        {
            throw new RepositoryDefinitionError(
                this.repositoryName,
                `its ${setting} is not a column of its own table '${this.tableName}': name one of that table's ` +
                `columns, such as ${this.table.$alias}.${declaredColumn.$column}.`
            );
        }

        return this.table.$definition.column(declaredColumn.$column);
    }

    /**
     * Refuses one column managed twice — the version stamped as a time,
     * or a timestamp that retires the row — since a commit could not
     * write both values into it.
     */
    private requireEachManagedOnce(managedColumns: ManagedColumns): void
    {
        const managedNames = [
            managedColumns.version?.columnPropertyName ?? null,
            managedColumns.createdAt,
            managedColumns.updatedAt,
            managedColumns.softDelete,
        ].filter((columnPropertyName) => columnPropertyName !== null);
        
        const repeatedName = managedNames.find((columnPropertyName, position) => managedNames.indexOf(columnPropertyName) !== position);

        if (repeatedName !== undefined)
        {
            throw new RepositoryDefinitionError(
                this.repositoryName,
                `the column '${repeatedName}' is named for two jobs among its versionColumn, its timestamps and ` +
                `its table's softDeletes column, and a commit writes each one itself. Give each job its own column.`
            );
        }
    }

    private get tableName(): string
    {
        return PersistedSubject.tableNameOf(this.table.$definition);
    }

    /**
     * Whether the `timestamps` setting is in its object form: an object
     * with exactly the keys `createdAt` and `updatedAt`, which an array's
     * index keys never are. A missing key would leave a time unstamped,
     * and another key — a `deletedAt` set here, say — would be ignored,
     * so both are refused.
     */
    private static isTimestampsObjectForm(timestamps: unknown): boolean
    {
        if (typeof timestamps !== "object" || timestamps === null)
        {
            return false;
        }

        const keys = Object.keys(timestamps);

        return keys.length === 2 && keys.includes("createdAt") && keys.includes("updatedAt");
    }

    /**
     * Whether a setting holds a column reference — an object carrying its
     * column's property name, as `posts.version` does — rather than a
     * column's name, an empty object or nothing.
     */
    private static isColumnReference(declaredColumn: unknown): declaredColumn is DeclaredColumn
    {
        return typeof declaredColumn === "object"
            && declaredColumn !== null
            && typeof (declaredColumn as { readonly $column?: unknown }).$column === "string";
    }
}
