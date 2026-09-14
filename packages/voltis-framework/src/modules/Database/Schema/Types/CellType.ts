import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/** What a cell of this column holds in a row: the declared type, `| null` when nullable. */
export type CellType<State extends ColumnState> =
    | State["type"]
    | (State["nullable"] extends true ? null : never);
