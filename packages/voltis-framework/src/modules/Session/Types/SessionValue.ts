import type { Instant } from "#voltis/modules/DateTime/Instant";
import type { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import type { LocalDateTime } from "#voltis/modules/DateTime/LocalDateTime";
import type { LocalTime } from "#voltis/modules/DateTime/LocalTime";

/**
 * Everything a session can hold: plain data, and the temporal values,
 * which are stored as text and rebuilt when they are read.
 */
export type SessionValue =
    | null
    | boolean
    | number
    | string
    | Instant
    | LocalDate
    | LocalDateTime
    | LocalTime
    | readonly SessionValue[]
    | { readonly [key: string]: SessionValue };
