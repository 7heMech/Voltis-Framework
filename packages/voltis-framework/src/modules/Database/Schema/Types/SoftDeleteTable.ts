/**
 * The type-only mark a table declared with the `softDeletes` option
 * carries, so the types can tell that its reads leave retired rows
 * out: a NOT NULL `belongsTo()` to such a table loads `null` for a
 * retired row. No value carries it at runtime, as with a table's
 * `$row`; the definition's `softDeleteColumn` is the runtime fact.
 */
export type SoftDeleteTable = {
    readonly $softDeletes: true;
};
