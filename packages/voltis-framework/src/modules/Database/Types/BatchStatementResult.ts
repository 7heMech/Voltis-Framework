import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";

/**
 * What one batch statement produced — returned in statement order,
 * one entry per statement, so a batch can end with a `returning`
 * insert or a read and hand its rows straight back. The count keeps
 * the verbs' honesty contract: `null` means this statement class
 * reports no count at all (`create table`, …); `0` is a genuine
 * "zero rows affected" answer from the server.
 */
export type BatchStatementResult = {
    readonly rows: readonly DatabaseRow[];
    readonly affectedCount: number | null;
};
