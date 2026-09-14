import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/**
 * What `select()` and `returning()` accept, given the aliases in scope:
 * a column reference, an aliased (or default-keyed) expression, or a
 * table reference / column set that expands to its columns.
 */
export type Selectable<Aliases extends string> =
    | { readonly $table: Aliases; readonly $column: string; readonly $state: ColumnState }
    | { readonly $as: string; readonly $type: unknown; readonly $refs: Aliases; readonly $mergeAction?: never }
    | { readonly $alias: Aliases; readonly $definitions: ColumnDefinitions };
