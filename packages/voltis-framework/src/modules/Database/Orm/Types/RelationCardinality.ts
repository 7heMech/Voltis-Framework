/**
 * What a loaded relation holds: `one` related row; `one-or-null`, a row
 * or `null` when none matches; or `many`, a list in the related table's
 * key order.
 */
export type RelationCardinality = "one" | "one-or-null" | "many";
