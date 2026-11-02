/**
 * The type-only mark a table declared without the `softDeletes` option
 * carries: its rows are deleted outright, never retired, so no read
 * leaves one out as retired, and a NOT NULL `belongsTo()` to it always
 * loads its row. The mark is the promise, and its absence the safe
 * reading: a table type without it — a soft-delete table, or one whose
 * type lost the mark to a hand-written `TableReference<…>` annotation —
 * is read as one that may retire rows, so a `belongsTo()` to it is
 * typed `| null`. No value carries it at runtime, as with a table's
 * `$row`; the definition's `softDeleteColumn` is the runtime fact.
 */
export type NoSoftDeletesTable = {
    readonly $noSoftDeletes: true;
};
