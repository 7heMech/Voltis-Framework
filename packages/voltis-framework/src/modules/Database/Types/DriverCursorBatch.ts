import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";

/**
 * One `DriverCursor.read()` result: the batch's rows plus the
 * statement's projection order. `columnNames` travels with EVERY
 * batch — the empty exhaustion batch included — so no consumer ever
 * reads a "known after the first read" field before it is true. The
 * order is the server's own RowDescription, the same honest
 * "first column" contract as `DriverQueryResult.columnNames`.
 */
export type DriverCursorBatch = {
    readonly rows: readonly DatabaseRow[];
    readonly columnNames: readonly string[];
};
