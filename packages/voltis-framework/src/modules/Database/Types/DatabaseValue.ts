import type { Instant } from "#voltis/modules/DateTime/Instant";
import type { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import type { LocalDateTime } from "#voltis/modules/DateTime/LocalDateTime";
import type { LocalTime } from "#voltis/modules/DateTime/LocalTime";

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
 *
 * Temporal values are the framework's own datetime primitives, matched
 * to what each column MEANS: `timestamptz` is an absolute instant
 * (`Instant`), `timestamp` a zone-free wall datetime (`LocalDateTime`),
 * `date` a calendar date (`LocalDate`), `time` a wall time
 * (`LocalTime`). Rows carry them back in exactly those shapes, and all
 * four bind outward as native Postgres temporal literals — never JSON
 * (the adapter serialises them; see `PgClientAdapter`). A plain `Date`
 * remains bindable for ecosystem interop, but no row ever carries one:
 * `Date` is an instant, so it is the honest form for none of the
 * zone-free temporal types.
 */
export type DatabaseValue =
    | string
    | number
    | bigint
    | boolean
    | null
    | Date
    | Instant
    | LocalDate
    | LocalDateTime
    | LocalTime
    | Uint8Array
    | readonly DatabaseValue[]
    | { readonly [key: string]: DatabaseValue };
