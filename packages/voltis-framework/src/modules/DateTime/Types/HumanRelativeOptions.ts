import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { LocalDate } from "@voltis/modules/DateTime/LocalDate";

/**
 * Output verbosity for `toHumanRelative(...)`.
 *
 *  - `Long`   (default): `"5 minutes ago"`, `"in 3 hours"`, `"a minute ago"`.
 *  - `Short`:             `"5 min ago"`, `"in 3 hr"`, `"1 min ago"`.
 *  - `Narrow`:            `"5m ago"`, `"3h"`, `"1m ago"`.
 *
 * `Long` is the most natural for paragraph copy. `Short` reads well in
 * dense feeds (Slack-style timestamps). `Narrow` is for badges and
 * chips where every character costs.
 *
 * Indefinite articles (`"a"`, `"an"`) are only used in `Long` style;
 * `Short` and `Narrow` always use a numeric prefix (`"1 min"`, `"1m"`).
 */
export const HumanRelativeStyle = {
    Long: "long",
    Short: "short",
    Narrow: "narrow",
} as const;

export type HumanRelativeStyle = (typeof HumanRelativeStyle)[keyof typeof HumanRelativeStyle];

/**
 * Time unit accepted by the `capUnit` option of `toHumanRelative(...)`.
 *
 * Setting `capUnit` *caps the largest unit* the formatter is allowed
 * to use — smaller units below the cap are still picked by the
 * normal distance-to-unit selection. e.g. `capUnit: "days"` renders a
 * 60-day-old event as `"60 days ago"` instead of letting it collapse
 * to `"2 months ago"`; a 5-hour-old event still renders as
 * `"5 hours ago"` because `hours` is below the cap.
 *
 * Useful for activity feeds and audit logs that want consistent
 * units across rows ("days since" style displays).
 */
export const HumanRelativeUnit = {
    Seconds: "seconds",
    Minutes: "minutes",
    Hours: "hours",
    Days: "days",
    Weeks: "weeks",
    Months: "months",
    Years: "years",
} as const;

export type HumanRelativeUnit = (typeof HumanRelativeUnit)[keyof typeof HumanRelativeUnit];

/**
 * Options accepted by `Instant.toHumanRelative(...)` and
 * `ZonedDateTime.toHumanRelative(...)`. All fields are optional.
 */
export type HumanRelativeOptions = {
    /**
     * Reference instant for the relative calculation. Defaults to
     * `Clock.now()` — supply explicitly for deterministic output in
     * tests, or to compute the distance between two arbitrary
     * instants without involving the system clock.
     */
    readonly reference?: Instant;

    /**
     * Output verbosity — see {@link HumanRelativeStyle}. Defaults to
     * `Long`.
     */
    readonly style?: HumanRelativeStyle;

    /**
     * Cap the largest unit the formatter may promote to. See
     * {@link HumanRelativeUnit} for the units and the rationale.
     */
    readonly capUnit?: HumanRelativeUnit;

    /**
     * Absolute distance — in seconds — below which the output is
     * `"just now"` (past) or `"in a moment"` (future) regardless of
     * the actual numeric value. Set to `0` to always render a
     * numeric distance, even for sub-second deltas. Defaults to `5`.
     */
    readonly justNowThresholdSeconds?: number;
};

/**
 * Options accepted by `LocalDate.toHumanRelative(...)`. Day-granularity
 * variant of {@link HumanRelativeOptions} — `LocalDate` has no time
 * component, so sub-day options (`justNowThresholdSeconds`, sub-day
 * `capUnit`) are not exposed.
 */
export type LocalDateHumanRelativeOptions = {
    /**
     * Reference calendar date. Defaults to `Clock.today()`, which
     * resolves the bound `Clock`'s today-in-default-zone.
     */
    readonly reference?: LocalDate;

    /**
     * Output verbosity — see {@link HumanRelativeStyle}.
     */
    readonly style?: HumanRelativeStyle;

    /**
     * Cap the largest unit the formatter may promote to. Sub-day
     * units (seconds / minutes / hours) are rejected at the type
     * level — `LocalDate` has no sub-day resolution to express.
     */
    readonly capUnit?: Extract<HumanRelativeUnit, "days" | "weeks" | "months" | "years">;
};
