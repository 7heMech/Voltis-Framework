/**
 * How a `ZonedDateTime` construction resolves a local wall-clock time
 * that is either ambiguous (DST overlap — exists twice) or skipped
 * (DST gap — doesn't exist).
 *
 * Names and semantics match TC39 Temporal's `Temporal.ZonedDateTime`
 * `disambiguation` option 1:1 so future migration is a no-op:
 *
 *  - `'earlier'`  — overlap: pick the first occurrence. Gap: bump
 *                   backward to the last valid time before the gap.
 *  - `'later'`    — overlap: pick the second occurrence. Gap: bump
 *                   forward to the first valid time after the gap.
 *  - `'compatible'` (default) — earlier for overlap, later for gap.
 *                   Same as Temporal's default and as Java `java.time`.
 *  - `'reject'`   — throw `AmbiguousLocalTimeError` on overlap or
 *                   `SkippedLocalTimeError` on a gap, never silently
 *                   pick one.
 */
export type DisambiguationPolicy = "earlier" | "later" | "compatible" | "reject";
