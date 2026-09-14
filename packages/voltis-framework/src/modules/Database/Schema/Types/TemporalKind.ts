/**
 * Which datetime primitive a temporal column carries — the foundation's
 * pinned map: `timestamptz` → `Instant`, `timestamp` → `LocalDateTime`,
 * `date` → `LocalDate`, `time` → `LocalTime`. An `Instant` column's date
 * parts exist only behind `atZone()`; the zone-free kinds extract
 * directly.
 */
export const TemporalKind = {
    Instant: "instant",
    LocalDateTime: "local-date-time",
    LocalDate: "local-date",
    LocalTime: "local-time",
} as const;

export type TemporalKind = typeof TemporalKind[keyof typeof TemporalKind];
