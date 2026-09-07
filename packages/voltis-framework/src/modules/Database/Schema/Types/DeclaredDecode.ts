/**
 * A per-cell conversion the builder declares and the row decoder
 * applies — never validation, and never a change to the driver's
 * pinned type map:
 *
 *   None    — the driver's value passes through untouched.
 *   Number  — the driver's int8 / numeric STRING parses through a
 *             safe-integer guard (`UnrepresentableNumericValueError`
 *             beyond it): `count()`, `rowNumber()` and `.asNumber()`.
 *   BigInt  — the string parses to a `bigint`, exact: `.asBigInt()`.
 *   Vector  — pgvector's text form parses to `readonly number[]`.
 */
export const DeclaredDecode = {
    None: "none",
    Number: "number",
    BigInt: "bigint",
    Vector: "vector",
} as const;

export type DeclaredDecode = typeof DeclaredDecode[keyof typeof DeclaredDecode];
