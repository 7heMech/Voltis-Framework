/**
 * Sub-second precision of an ISO 8601 serialised value (`.toIso(...)`,
 * `.toJSON()`) and the default for any parser that accepts a
 * `precision` option.
 *
 *  - `Seconds`      — second precision, e.g. `2024-05-09T12:00:00Z`.
 *  - `Milliseconds` — three-digit millisecond precision (default),
 *                     e.g. `2024-05-09T12:00:00.123Z`. Matches the
 *                     resolution of the underlying epoch-millis
 *                     storage.
 *
 * Microsecond / nanosecond precision is deliberately not exposed in
 * v1 — the backing storage is millisecond-precision, so higher
 * resolutions would silently truncate. Reach for TC39 Temporal when
 * sub-millisecond precision matters.
 *
 * The runtime values are the lowercase string forms so they round-trip
 * through JSON and config files legibly, mirroring the `Weekday`
 * pattern.
 */
export const IsoPrecision = {
    Seconds: "seconds",
    Milliseconds: "milliseconds",
} as const;

export type IsoPrecision = (typeof IsoPrecision)[keyof typeof IsoPrecision];
