/**
 * The type-only mark a table declared without the `timestamps` option
 * carries: nothing stamps its rows' times, so `withTimestamps()` on a
 * write to it has nothing to stamp and is a compile error. The mark is
 * the promise, and its absence the permissive reading: a table type
 * without it — one declared with the option, or one whose type lost the
 * mark to a hand-written `TableReference<…>` annotation — compiles, and
 * a write refuses at runtime what its table cannot honour. No value
 * carries it at runtime; the definition's `timestampColumns` is the
 * runtime fact.
 */
export type NoTimestampsTable = {
    readonly $noTimestamps: true;
};
