/**
 * The access method an index is built with (`CREATE INDEX … USING …`).
 *
 *   Btree — the default: equality, ranges and ordering over one or
 *           more columns.
 *   Gin   — containment and membership: jsonb documents, arrays and
 *           full-text vectors.
 *   Gist  — range and geometric types, and nearest-neighbour ordering.
 *   Hash  — equality alone, for a column never ranged over.
 *   Brin  — block ranges over a large table whose values follow its
 *           physical order.
 *
 * Recorded on the declaration; nothing is emitted or checked against
 * the database.
 */
export const IndexMethod = {
    Btree: "btree",
    Gin: "gin",
    Gist: "gist",
    Hash: "hash",
    Brin: "brin",
} as const;

export type IndexMethod = typeof IndexMethod[keyof typeof IndexMethod];
