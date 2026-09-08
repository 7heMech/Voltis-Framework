/**
 * The operator family a column belongs to — what decides which
 * operators its reference exposes, how the grammar casts its binds and
 * how the decoder reads its cells. Every family expression class and
 * every column class is keyed on one of these literals; dispatch is by
 * literal table, never by class name.
 */
export const ColumnFamily = {
    Numeric: "numeric",
    Text: "text",
    Enum: "enum",
    Boolean: "boolean",
    Temporal: "temporal",
    Jsonb: "jsonb",
    Binary: "binary",
    Array: "array",
    Vector: "vector",
    Fulltext: "fulltext",
    Opaque: "opaque",
    Encrypted: "encrypted",
} as const;

export type ColumnFamily = typeof ColumnFamily[keyof typeof ColumnFamily];
