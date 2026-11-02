/**
 * Why `Identity.of()` refused an id:
 *
 * - `unsafe-integer`: a numeric id that is not a safe integer. A
 *   fraction, `NaN` or `Infinity` identifies nothing (`NaN` is not even
 *   equal to itself), and past 2^53 two different ids can collapse into
 *   one number.
 * - `lone-surrogate`: a string id holding a lone surrogate, half of a
 *   UTF-16 pair. It has no UTF-8 form, so no database column, request
 *   or log line can carry the id as written.
 */
export type InvalidEntityKeyReason =
    | "unsafe-integer"
    | "lone-surrogate";
