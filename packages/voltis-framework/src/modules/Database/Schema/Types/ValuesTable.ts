import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { TableColumns } from "@voltis/modules/Database/Schema/Types/TableColumns";
import type { ValuesSource } from "@voltis/modules/Database/Schema/ValuesSource";

/** What `valuesSource()` returns, as userland sees it: the source's `$` metadata plus one typed column reference per declared key. */
export type ValuesTable<Alias extends string, Definitions extends ColumnDefinitions> =
    & ValuesSource<Alias, Definitions>
    & TableColumns<Alias, Definitions>;
