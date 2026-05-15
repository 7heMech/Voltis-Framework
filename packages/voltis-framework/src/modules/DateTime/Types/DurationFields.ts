/**
 * A bag of integer-valued duration components. Every field is optional;
 * missing fields are treated as zero.
 *
 * Years and months are **calendar units** — they have no fixed length
 * in seconds (a month is 28, 29, 30, or 31 days). Operations that
 * require a fixed length (`Duration.toMillis()`, `Duration.toSeconds()`)
 * throw `UnsupportedDurationUnitError` when calendar units are present.
 * Use `.total(unit)` for an explicit lossy reduction, or apply the
 * duration to an `Instant` for a calendar-correct answer.
 *
 * Weeks are normalised to days only when interacting with date types
 * (one week = seven days, unconditionally). The wire format preserves
 * `W` separately so `P1W` round-trips to itself rather than `P7D`.
 *
 * Negative values are allowed — a duration like `{ days: -3 }` is
 * three days into the past.
 */
export type DurationFields = {
    readonly years?: number;
    readonly months?: number;
    readonly weeks?: number;
    readonly days?: number;
    readonly hours?: number;
    readonly minutes?: number;
    readonly seconds?: number;
    readonly milliseconds?: number;
};
