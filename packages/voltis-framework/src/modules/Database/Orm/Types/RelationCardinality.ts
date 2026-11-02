/**
 * What a loaded relation holds: `one` related row; `one-unless-retired`,
 * the row, or `null` when it is retired on a table with the
 * `softDeletes` option; `one-or-null`, a row or `null` when none matches;
 * or `many`, a list in the related table's key order.
 */
export type RelationCardinality = "one" | "one-unless-retired" | "one-or-null" | "many";
