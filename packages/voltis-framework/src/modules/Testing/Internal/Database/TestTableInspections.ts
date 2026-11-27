import type { SearchPathPlacement } from "@voltis/modules/Database/Schema/Inspection/Types/SearchPathPlacement";
import type { UnusableTableInspection } from "@voltis/modules/Database/Schema/Inspection/Types/TableInspection";

/** Where an unusable relation sits: its schema, its placement, the schema an install creates in, and a schema the search path names first that the connection cannot use. */
export type TestPlacementOptions = {
    readonly schemaName?: string;
    readonly placement?: SearchPathPlacement;
    readonly creationSchema?: string | null;
    readonly skippedFirstSchema?: string | null;
};

/**
 * Builds the inspections `SearchPathTableInspector` returns, for a case
 * that constructs a refusal from one rather than reading a database. Each
 * defaults to a relation in `public`, the schema an install creates in.
 */
export class TestTableInspections
{
    public static readonly displayName: string = "TestTableInspections";

    /** A table named `tableName` that lacks `missingColumns`, its other columns of type `text`. */
    public static mismatched(
        tableName: string,
        missingColumns: readonly string[],
        options: TestPlacementOptions & { readonly columnTypes?: ReadonlyMap<string, string> } = {}
    ): UnusableTableInspection
    {
        return {
            state: "mismatched",
            tableName: tableName,
            creationSchema: options.creationSchema === undefined ? "public" : options.creationSchema,
            skippedFirstSchema: options.skippedFirstSchema ?? null,
            schemaName: options.schemaName ?? "public",
            placement: options.placement ?? "in-creation-schema",
            missingColumns: missingColumns,
            columnTypes: options.columnTypes ?? new Map<string, string>([["id", "text"]]),
        };
    }

    /** A relation named `tableName` that is not a table, of `relationKind` (`"view"`). */
    public static notATable(tableName: string, relationKind: string, options: TestPlacementOptions = {}): UnusableTableInspection
    {
        return {
            state: "not-a-table",
            tableName: tableName,
            creationSchema: options.creationSchema === undefined ? "public" : options.creationSchema,
            skippedFirstSchema: options.skippedFirstSchema ?? null,
            schemaName: options.schemaName ?? "public",
            placement: options.placement ?? "in-creation-schema",
            relationKind: relationKind,
        };
    }
}
