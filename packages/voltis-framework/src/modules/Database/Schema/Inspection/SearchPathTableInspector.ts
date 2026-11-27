import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { NoCreationSchemaError } from "@voltis/modules/Database/Errors/NoCreationSchemaError";
import { SearchPathSchemaMissingError } from "@voltis/modules/Database/Errors/SearchPathSchemaMissingError";
import { SearchPathSettingParser } from "@voltis/modules/Database/Schema/Inspection/SearchPathSettingParser";
import type { SearchPathPlacement } from "@voltis/modules/Database/Schema/Inspection/Types/SearchPathPlacement";
import type { TableInspection } from "@voltis/modules/Database/Schema/Inspection/Types/TableInspection";
import type { TableInstallStep } from "@voltis/modules/Database/Schema/Inspection/Types/TableInstallStep";

type RelationRow = {
    readonly creation_schema: string | null;
    readonly found_schema: string | null;
    readonly relation_kind: string | null;
    readonly found_position: number | null;
    readonly creation_position: number | null;
    readonly search_path_setting: string | null;
    readonly usable_schemas: readonly string[] | null;
};

type ColumnRow = {
    readonly name: string;
    readonly type: string;
};

/**
 * Reads what a framework module's table name reaches on a connection's
 * search path, for the modules that install a table of their own: the
 * mail history, the queue and the session.
 *
 * A module's statements name its table without a schema, so Postgres finds
 * it by looking through the schemas the search path lists, in order, and
 * uses the first relation of that name: this inspector looks that relation
 * up, with its schema and its kind. An install's `create table if not
 * exists` names no schema either, so Postgres creates the table in the
 * creation schema, the first schema on the search path that exists, and
 * looks for the name there alone. The inspector reads that schema too: an
 * install must never create a table under a name that already reaches
 * something in another schema, since every statement naming it without a
 * schema would then reach the new table instead.
 *
 * Postgres passes over a schema the search path names when no schema of
 * that name exists, or the connection's role may not use it, so a mistyped
 * or uncreated schema would send an install's table to the next schema on
 * the path, and nothing would say so. The inspector reads the search path
 * as the session holds it to find that case, and an install refuses it.
 *
 * It reads from the write side, since a replica can lag behind an install.
 */
export class SearchPathTableInspector
{
    public static readonly displayName: string = "SearchPathTableInspector";

    private static readonly RELATION_SQL: string =
        "select current_schema()::text as creation_schema, " +
        "namespace.nspname::text as found_schema, " +
        "relation.relkind::text as relation_kind, " +
        "array_position(current_schemas(true), namespace.nspname) as found_position, " +
        "array_position(current_schemas(true), current_schema()) as creation_position, " +
        "current_setting('search_path') as search_path_setting, " +
        "current_schemas(false)::text[] as usable_schemas " +
        "from (select to_regclass($1) as relation_id) as lookup " +
        "left join pg_class as relation on relation.oid = lookup.relation_id " +
        "left join pg_namespace as namespace on namespace.oid = relation.relnamespace";

    private static readonly COLUMNS_SQL: string =
        "select attname::text as name, format_type(atttypid, atttypmod) as type from pg_attribute " +
        "where attrelid = to_regclass($1) and attnum > 0 and not attisdropped order by attnum";

    /**
     * The names on a search path that Postgres may pass over without the
     * path being wrong: `$user`, the schema named after the connection's
     * role, which most databases never create, and `pg_temp`, the session's
     * temporary schema, which exists only once the session creates a
     * temporary table.
     */
    private static readonly OPTIONAL_SEARCH_PATH_NAMES: ReadonlySet<string> = new Set<string>(["$user", "pg_temp"]);

    /** The kinds of relation a module can use as its table: an ordinary table and a partitioned one. */
    private static readonly TABLE_KINDS: ReadonlySet<string> = new Set<string>(["r", "p"]);

    private static readonly RELATION_KIND_NAMES: ReadonlyMap<string, string> = new Map<string, string>([
        ["v", "view"],
        ["m", "materialized view"],
        ["f", "foreign table"],
        ["S", "sequence"],
        ["i", "index"],
        ["I", "partitioned index"],
        ["c", "composite type"],
        ["t", "TOAST table"],
    ]);

    public constructor(private readonly connection: DatabaseConnection) {}

    /** What `tableName` reaches, judged against `requiredColumns`, the columns the module writes. */
    public async inspect(tableName: string, requiredColumns: readonly string[]): Promise<TableInspection>
    {
        const quotedName = SearchPathTableInspector.quoteIdentifier(tableName);
        const relationRows = await this.connection.write.select<RelationRow>(SearchPathTableInspector.RELATION_SQL, [quotedName]);
        const relationRow = relationRows[0] ?? null;
        const creationSchema = relationRow?.creation_schema ?? null;
        const skippedFirstSchema = SearchPathTableInspector.skippedFirstSchemaOf(relationRow);

        if (relationRow === null || relationRow.found_schema === null || relationRow.relation_kind === null)
        {
            return { state: "absent", tableName: tableName, creationSchema: creationSchema, skippedFirstSchema: skippedFirstSchema };
        }

        const schema = relationRow.found_schema;
        const placement = SearchPathTableInspector.placementOf(relationRow);

        if (SearchPathTableInspector.TABLE_KINDS.has(relationRow.relation_kind) === false)
        {
            return {
                state: "not-a-table",
                tableName: tableName,
                creationSchema: creationSchema,
                skippedFirstSchema: skippedFirstSchema,
                schemaName: schema,
                placement: placement,
                relationKind: SearchPathTableInspector.RELATION_KIND_NAMES.get(relationRow.relation_kind) ?? "relation",
            };
        }

        const columnRows = await this.connection.write.select<ColumnRow>(SearchPathTableInspector.COLUMNS_SQL, [quotedName]);
        const columnTypes = new Map(columnRows.map((columnRow) => [columnRow.name, columnRow.type]));
        const missingColumns = requiredColumns.filter((columnName) => columnTypes.has(columnName) === false);

        if (missingColumns.length > 0)
        {
            return {
                state: "mismatched",
                tableName: tableName,
                creationSchema: creationSchema,
                skippedFirstSchema: skippedFirstSchema,
                schemaName: schema,
                placement: placement,
                missingColumns: missingColumns,
                columnTypes: columnTypes,
            };
        }

        return {
            state: "installed",
            tableName: tableName,
            creationSchema: creationSchema,
            skippedFirstSchema: skippedFirstSchema,
            schemaName: schema,
            placement: placement,
            columnTypes: columnTypes,
        };
    }

    /**
     * What an install does with a table, by its inspection. Throws
     * `SearchPathSchemaMissingError` when the first schema the search path
     * names, `$user` and `pg_temp` aside, is one the connection cannot
     * use, whatever the table's state, and `NoCreationSchemaError` when the
     * table would be created but no schema on the search path exists.
     */
    public static installStepFor(inspection: TableInspection): TableInstallStep
    {
        if (inspection.skippedFirstSchema !== null)
        {
            throw new SearchPathSchemaMissingError(inspection.tableName, inspection.skippedFirstSchema, inspection.creationSchema);
        }

        if (inspection.state === "installed")
        {
            return inspection.placement === "in-creation-schema"
                ? { step: "ensure", schemaName: inspection.schemaName }
                : { step: "keep", schemaName: inspection.schemaName };
        }

        if (inspection.state !== "absent")
        {
            return { step: "refuse", unusable: inspection };
        }

        if (inspection.creationSchema === null)
        {
            throw new NoCreationSchemaError(inspection.tableName);
        }

        return { step: "create", schemaName: inspection.creationSchema };
    }

    /** `schema.table`, as a message names a table. */
    public static qualifiedName(schema: string, tableName: string): string
    {
        return `${schema}.${tableName}`;
    }

    /** What an inspection found, as a message names it: `table`, `view`. */
    public static relationKindOf(inspection: Extract<TableInspection, { readonly schemaName: string }>): string
    {
        return inspection.state === "not-a-table" ? inspection.relationKind : "table";
    }

    private static placementOf(relationRow: RelationRow): SearchPathPlacement
    {
        if (relationRow.creation_schema === null || relationRow.creation_position === null)
        {
            return "before-creation-schema";
        }

        if (relationRow.found_schema === relationRow.creation_schema)
        {
            return "in-creation-schema";
        }

        return relationRow.found_position !== null && relationRow.found_position > relationRow.creation_position
            ? "after-creation-schema"
            : "before-creation-schema";
    }

    /**
     * The first schema the session's search path names, `$user` and
     * `pg_temp` aside, when it is not among the schemas the connection can
     * use (`current_schemas(false)`, which leaves out every schema Postgres
     * passes over), or `null` when it is.
     */
    private static skippedFirstSchemaOf(relationRow: RelationRow | null): string | null
    {
        if (relationRow === null || relationRow.search_path_setting === null)
        {
            return null;
        }

        const usableSchemas = new Set<string>(relationRow.usable_schemas ?? []);

        for (const schemaName of SearchPathSettingParser.schemaNamesOf(relationRow.search_path_setting))
        {
            if (SearchPathTableInspector.OPTIONAL_SEARCH_PATH_NAMES.has(schemaName) === false)
            {
                return usableSchemas.has(schemaName) ? null : schemaName;
            }
        }

        return null;
    }

    private static quoteIdentifier(identifier: string): string
    {
        return `"${identifier.replaceAll("\"", "\"\"")}"`;
    }
}
