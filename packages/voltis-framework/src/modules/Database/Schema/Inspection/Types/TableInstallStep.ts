import type { UnusableTableInspection } from "@voltis/modules/Database/Schema/Inspection/Types/TableInspection";

/**
 * What an install does with one of a module's tables, by what the table's
 * name reaches on the search path. The creation schema is the schema a
 * `create table` naming no schema creates in, the first schema on the
 * search path that exists.
 *
 * - `create`: the name reaches nothing, so the install creates the table in
 *   `schemaName`, the creation schema.
 * - `ensure`: the table is already in `schemaName`, the creation schema.
 *   The install runs its statements again, which create nothing that is
 *   already there and add an index that is missing.
 * - `keep`: the table is in `schemaName`, which is not the creation schema.
 *   The install runs nothing, because a table it created in the creation
 *   schema would be found by the module's queries in place of this one, and
 *   would be empty.
 * - `refuse`: the name reaches something the module cannot use. The install
 *   creates nothing, because a new table of that name would either never be
 *   found, or be found in place of what is there by every statement that
 *   names the table without a schema, the application's own included.
 */
export type TableInstallStep =
    | { readonly step: "create"; readonly schemaName: string }
    | { readonly step: "ensure"; readonly schemaName: string }
    | { readonly step: "keep"; readonly schemaName: string }
    | { readonly step: "refuse"; readonly unusable: UnusableTableInspection };
