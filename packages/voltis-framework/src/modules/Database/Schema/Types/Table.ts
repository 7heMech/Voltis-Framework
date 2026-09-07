import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { TableColumns } from "@voltis/modules/Database/Schema/Types/TableColumns";
import type { TableReference } from "@voltis/modules/Database/Schema/TableReference";

/**
 * What `table()` and `alias()` return, as userland sees it: the
 * `$`-prefixed metadata of the runtime `TableReference` plus one typed
 * column reference per declared property. The runtime object carries
 * the column objects as own properties; this type is the lens that
 * names them.
 */
export type Table<Alias extends string, Definitions extends ColumnDefinitions> =
    & TableReference<Alias, Definitions>
    & TableColumns<Alias, Definitions>;
