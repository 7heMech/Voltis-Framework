/**
 * Every value that can cross the SQL boundary, in either direction —
 * the honest, enumerable domain of a bound parameter going out and of
 * a column value coming back.
 *
 * `undefined` is deliberately absent: an `undefined` parameter is a bug
 * (a missing variable, a typo'd property), not a null, and it fails at
 * compile time rather than being silently coerced.
 *
 * `bigint` is accepted as an outgoing parameter; note that Postgres
 * `int8` comes BACK as `string` (see the pinned type map in
 * `Drivers/Postgres/Internal/PgTypeParsers.ts`) because values beyond
 * 2^53 lose integer precision as `number` — no silent loss.
 */
export type DatabaseValue =
    | string
    | number
    | bigint
    | boolean
    | null
    | Date
    | Uint8Array
    | readonly DatabaseValue[]
    | { readonly [key: string]: DatabaseValue };
