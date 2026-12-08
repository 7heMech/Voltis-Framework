import { IsoPrecision, Weekday } from "voltis/datetime";

/**
 * DateTime module configuration — settings for the framework's
 * `voltis/datetime` primitives.
 */
export const datetimeConfig = {
    iso: {
        /**
         * Sub-second precision used by `Instant.toIso()` / `toJSON()`
         * when no per-call override is supplied.
         */
        precision: IsoPrecision.Milliseconds,
    },
    /**
     * Start of the calendar week — affects `LocalDate.startOfWeek()`
     * and `endOfWeek()`. ISO 8601 uses Monday.
     */
    weekStart: Weekday.Monday,
} as const;
