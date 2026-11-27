import type { SearchPathPlacement } from "@voltis/modules/Database/Schema/Inspection/Types/SearchPathPlacement";

/**
 * What a table name reaches on a connection's search path, as a statement
 * naming the table without a schema reaches it, judged against the columns
 * a framework module writes to the table:
 *
 * - `absent`: nothing.
 * - `installed`: a table that holds every column the module writes.
 * - `mismatched`: a table that lacks `missingColumns`. A table whose every
 *   column was dropped lacks all of them.
 * - `not-a-table`: a view, a sequence, an index or another relation that
 *   is not a table, named by `relationKind` (`"view"`).
 *
 * `creationSchema` is the schema a `create table` naming no schema creates
 * in, the first schema the search path names that exists, or `null` when
 * none does. `columnTypes` maps each column the table holds to its type as
 * Postgres writes it (`format_type()`), for a module that checks a type.
 */
export type TableInspection =
    | {
        readonly state: "absent";
        readonly tableName: string;
        readonly creationSchema: string | null;
    }
    | {
        readonly state: "installed";
        readonly tableName: string;
        readonly creationSchema: string | null;
        readonly schemaName: string;
        readonly placement: SearchPathPlacement;
        readonly columnTypes: ReadonlyMap<string, string>;
    }
    | {
        readonly state: "mismatched";
        readonly tableName: string;
        readonly creationSchema: string | null;
        readonly schemaName: string;
        readonly placement: SearchPathPlacement;
        readonly missingColumns: readonly string[];
        readonly columnTypes: ReadonlyMap<string, string>;
    }
    | {
        readonly state: "not-a-table";
        readonly tableName: string;
        readonly creationSchema: string | null;
        readonly schemaName: string;
        readonly placement: SearchPathPlacement;
        readonly relationKind: string;
    };

/** A table name that reaches something a module cannot use: a table of another shape, or a relation that is not a table. */
export type UnusableTableInspection = Extract<TableInspection, { readonly state: "mismatched" | "not-a-table" }>;
