import type { UnusableTableInspection } from "@voltis/modules/Database/Schema/Inspection/Types/TableInspection";

/**
 * What an install does with one of a module's tables, by what the table's
 * name reaches on the search path:
 *
 * - `create`: the name reaches nothing. The install creates the table in
 *   `schemaName`, the first schema the search path names that exists.
 * - `ensure`: the table is installed in `schemaName`, where an install
 *   creates it. The install runs its statements again, which create nothing
 *   that is there and add an index that is missing.
 * - `keep`: the table is installed in `schemaName`, which is not where an
 *   install creates it. The install runs nothing, since a table created
 *   under the same name would stand ahead of this one, empty.
 * - `refuse`: the name reaches something the module cannot use. The install
 *   creates nothing: a table created under the same name would either never
 *   be reached, or be reached ahead of what is there by every statement
 *   naming it without a schema, the application's own among them.
 */
export type TableInstallStep =
    | { readonly step: "create"; readonly schemaName: string }
    | { readonly step: "ensure"; readonly schemaName: string }
    | { readonly step: "keep"; readonly schemaName: string }
    | { readonly step: "refuse"; readonly unusable: UnusableTableInspection };
