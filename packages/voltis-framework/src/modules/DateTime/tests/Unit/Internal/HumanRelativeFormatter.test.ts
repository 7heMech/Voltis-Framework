import { describe, expect, test } from "bun:test";

import { HumanRelativeFormatter } from "@voltis/modules/DateTime/Internal/HumanRelativeFormatter";

const MILLISECONDS_PER_SECOND = 1_000;
const MILLISECONDS_PER_MINUTE = 60 * MILLISECONDS_PER_SECOND;
const MILLISECONDS_PER_HOUR = 60 * MILLISECONDS_PER_MINUTE;
const MILLISECONDS_PER_DAY = 24 * MILLISECONDS_PER_HOUR;
const MILLISECONDS_PER_WEEK = 7 * MILLISECONDS_PER_DAY;
const AVERAGE_DAYS_PER_YEAR = 365.2425;
const AVERAGE_DAYS_PER_MONTH = AVERAGE_DAYS_PER_YEAR / 12;
const MILLISECONDS_PER_MONTH = MILLISECONDS_PER_DAY * AVERAGE_DAYS_PER_MONTH;
const MILLISECONDS_PER_YEAR = MILLISECONDS_PER_DAY * AVERAGE_DAYS_PER_YEAR;

/**
 * Direct tests for the formatter. `Instant.toHumanRelative` and
 * `ZonedDateTime.toHumanRelative` route through `fromMilliseconds`;
 * `LocalDate.toHumanRelative` routes through `fromDays`. Pinning the
 * bucket boundaries here keeps the public API tests free to focus on
 * wiring rather than text contents.
 */
describe("HumanRelativeFormatter.fromMilliseconds — just-now threshold", () =>
{
    test("a sub-threshold past delta renders 'just now' in long style", () =>
    {
        // 2 seconds is well under the default 5-second threshold.
        expect(HumanRelativeFormatter.fromMilliseconds(-2 * MILLISECONDS_PER_SECOND)).toBe("just now");
    });

    test("a sub-threshold future delta renders 'in a moment' in long style", () =>
    {
        expect(HumanRelativeFormatter.fromMilliseconds(2 * MILLISECONDS_PER_SECOND)).toBe("in a moment");
    });

    test("the default threshold is exactly 5 seconds — 5s falls out of just-now bucket", () =>
    {
        // The boundary check uses `<`, so exactly 5s falls out of the
        // just-now bucket. The threshold pins behaviour at the
        // documented value rather than letting it drift.
        expect(HumanRelativeFormatter.fromMilliseconds(-(5 * MILLISECONDS_PER_SECOND))).toBe("5 seconds ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-(6 * MILLISECONDS_PER_SECOND))).toBe("6 seconds ago");
    });

    test("a custom threshold of 0 always emits a numeric distance", () =>
    {
        // The escape hatch for callers that never want the just-now
        // bucket (audit logs, exact-time displays).
        expect(HumanRelativeFormatter.fromMilliseconds(-500, { justNowThresholdSeconds: 0 })).toBe("1 second ago");
        expect(HumanRelativeFormatter.fromMilliseconds(1, { justNowThresholdSeconds: 0 })).toBe("in 0 seconds");
    });

    test("a custom threshold of 30 captures everything under 30 seconds", () =>
    {
        expect(HumanRelativeFormatter.fromMilliseconds(-(29 * MILLISECONDS_PER_SECOND), { justNowThresholdSeconds: 30 })).toBe("just now");
        expect(HumanRelativeFormatter.fromMilliseconds(-(31 * MILLISECONDS_PER_SECOND), { justNowThresholdSeconds: 30 })).toBe("31 seconds ago");
    });

    test("short style uses 'now' / 'soon' instead of long-form phrases", () =>
    {
        expect(HumanRelativeFormatter.fromMilliseconds(-2 * MILLISECONDS_PER_SECOND, { style: "short" })).toBe("now");
        expect(HumanRelativeFormatter.fromMilliseconds(2 * MILLISECONDS_PER_SECOND, { style: "short" })).toBe("soon");
    });

    test("narrow style shares the short compact form", () =>
    {
        expect(HumanRelativeFormatter.fromMilliseconds(-2 * MILLISECONDS_PER_SECOND, { style: "narrow" })).toBe("now");
        expect(HumanRelativeFormatter.fromMilliseconds(2 * MILLISECONDS_PER_SECOND, { style: "narrow" })).toBe("soon");
    });
});

describe("HumanRelativeFormatter.fromMilliseconds — sub-day classification ladder", () =>
{
    test("seconds bucket: distances under 45s render as 'N seconds ago'", () =>
    {
        // 30s is the canonical mid-bucket value — past the 5s
        // just-now cutoff, before the 45s minute promotion.
        expect(HumanRelativeFormatter.fromMilliseconds(-30 * MILLISECONDS_PER_SECOND)).toBe("30 seconds ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-44 * MILLISECONDS_PER_SECOND)).toBe("44 seconds ago");
    });

    test("at 45s the classifier promotes to 'a minute ago' (singular indefinite article)", () =>
    {
        // The "a minute" / "an hour" indefinite article only renders
        // in long style — short/narrow always use numeric prefixes.
        expect(HumanRelativeFormatter.fromMilliseconds(-45 * MILLISECONDS_PER_SECOND)).toBe("a minute ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-89 * MILLISECONDS_PER_SECOND)).toBe("a minute ago");
    });

    test("at 90s the classifier rolls into multi-minute rendering", () =>
    {
        // 90s rounds to 2 minutes — moving out of the single-minute
        // "a minute" bucket and into "N minutes".
        expect(HumanRelativeFormatter.fromMilliseconds(-90 * MILLISECONDS_PER_SECOND)).toBe("2 minutes ago");
    });

    test("minutes bucket extends up to 45 minutes before promoting", () =>
    {
        expect(HumanRelativeFormatter.fromMilliseconds(-30 * MILLISECONDS_PER_MINUTE)).toBe("30 minutes ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-44 * MILLISECONDS_PER_MINUTE)).toBe("44 minutes ago");
    });

    test("at 45 minutes the classifier promotes to 'an hour ago' (note article 'an')", () =>
    {
        // 'an' is special-cased for the hours unit; every other unit
        // uses 'a'. This pins the article selection so a future
        // refactor doesn't silently regress to 'a hour'.
        expect(HumanRelativeFormatter.fromMilliseconds(-45 * MILLISECONDS_PER_MINUTE)).toBe("an hour ago");
    });

    test("hours bucket extends to 22 hours before promoting", () =>
    {
        expect(HumanRelativeFormatter.fromMilliseconds(-21 * MILLISECONDS_PER_HOUR)).toBe("21 hours ago");
    });

    test("at 22 hours the classifier promotes to 'a day ago'", () =>
    {
        // 22h-36h all read "a day ago" rather than "22 hours ago" —
        // the bucket is wide because a 23h-old event reads more
        // naturally as "a day" than as "23 hours" in casual copy.
        expect(HumanRelativeFormatter.fromMilliseconds(-22 * MILLISECONDS_PER_HOUR)).toBe("a day ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-35 * MILLISECONDS_PER_HOUR)).toBe("a day ago");
    });

    test("at 36 hours the classifier rolls into multi-day rendering", () =>
    {
        // 36h rounds to 2 days — moving out of the single-day bucket.
        expect(HumanRelativeFormatter.fromMilliseconds(-36 * MILLISECONDS_PER_HOUR)).toBe("2 days ago");
    });

    test("days bucket extends to 7 days before promoting to weeks", () =>
    {
        expect(HumanRelativeFormatter.fromMilliseconds(-2 * MILLISECONDS_PER_DAY)).toBe("2 days ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-6 * MILLISECONDS_PER_DAY)).toBe("6 days ago");
    });

    test("at 7 days the classifier promotes to 'a week ago'", () =>
    {
        expect(HumanRelativeFormatter.fromMilliseconds(-7 * MILLISECONDS_PER_DAY)).toBe("a week ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-13 * MILLISECONDS_PER_DAY)).toBe("a week ago");
    });

    test("weeks bucket extends to ~45 days before promoting to months", () =>
    {
        // 21 days rounds to 3 weeks via the week divisor.
        expect(HumanRelativeFormatter.fromMilliseconds(-21 * MILLISECONDS_PER_DAY)).toBe("3 weeks ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-44 * MILLISECONDS_PER_DAY)).toBe("6 weeks ago");
    });

    test("at 45 days the classifier promotes to 'a month ago'", () =>
    {
        expect(HumanRelativeFormatter.fromMilliseconds(-45 * MILLISECONDS_PER_DAY)).toBe("a month ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-59 * MILLISECONDS_PER_DAY)).toBe("a month ago");
    });

    test("months bucket extends to ~12 months before promoting to years", () =>
    {
        // Use the Gregorian average month length to compute a 3-month
        // distance; renders as "3 months ago" via the rounded month
        // divisor.
        expect(HumanRelativeFormatter.fromMilliseconds(-3 * MILLISECONDS_PER_MONTH)).toBe("3 months ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-11 * MILLISECONDS_PER_MONTH)).toBe("11 months ago");
    });

    test("at 12 months the classifier promotes to 'a year ago'", () =>
    {
        expect(HumanRelativeFormatter.fromMilliseconds(-12 * MILLISECONDS_PER_MONTH)).toBe("a year ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-17 * MILLISECONDS_PER_MONTH)).toBe("a year ago");
    });

    test("years bucket extends indefinitely", () =>
    {
        expect(HumanRelativeFormatter.fromMilliseconds(-3 * MILLISECONDS_PER_YEAR)).toBe("3 years ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-25 * MILLISECONDS_PER_YEAR)).toBe("25 years ago");
    });
});

describe("HumanRelativeFormatter.fromMilliseconds — past vs future symmetry", () =>
{
    test("the same |distance| renders with directional markers — past 'ago' / future 'in'", () =>
    {
        // The classifier is sign-agnostic; only the renderer
        // inflects. Pinning both directions for the same magnitude
        // guarantees there's no asymmetric bug (e.g. future deltas
        // skipping the just-now path).
        expect(HumanRelativeFormatter.fromMilliseconds(-3 * MILLISECONDS_PER_HOUR)).toBe("3 hours ago");
        expect(HumanRelativeFormatter.fromMilliseconds(3 * MILLISECONDS_PER_HOUR)).toBe("in 3 hours");
    });

    test("'a' / 'an' articles apply to future renders too", () =>
    {
        expect(HumanRelativeFormatter.fromMilliseconds(-45 * MILLISECONDS_PER_MINUTE)).toBe("an hour ago");
        expect(HumanRelativeFormatter.fromMilliseconds(45 * MILLISECONDS_PER_MINUTE)).toBe("in an hour");
    });
});

describe("HumanRelativeFormatter.fromMilliseconds — style variants", () =>
{
    test("short style emits abbreviated units; the abbreviations are not pluralised", () =>
    {
        // Conventional abbreviations (min/hr/wk/mo/yr) read naturally
        // as either singular or plural in context — '5 min ago' is
        // the dense-feed UI norm.
        expect(HumanRelativeFormatter.fromMilliseconds(-(5 * MILLISECONDS_PER_MINUTE), { style: "short" })).toBe("5 min ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-(3 * MILLISECONDS_PER_HOUR), { style: "short" })).toBe("3 hr ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-(2 * MILLISECONDS_PER_WEEK), { style: "short" })).toBe("2 wk ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-(3 * MILLISECONDS_PER_MONTH), { style: "short" })).toBe("3 mo ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-(3 * MILLISECONDS_PER_YEAR), { style: "short" })).toBe("3 yr ago");
    });

    test("short style pluralises 'day' because it is the full word, not an abbreviation", () =>
    {
        // 'day' is the only short-style noun that isn't a clipped
        // abbreviation, so it inflects naturally — '2 day ago' reads
        // ungrammatically. Singular '1 day' and plural '2 days' must
        // both render correctly.
        expect(HumanRelativeFormatter.fromMilliseconds(-(2 * MILLISECONDS_PER_DAY), { style: "short" })).toBe("2 days ago");
        // 22h-36h promotes to the single-day bucket; cap='days' to
        // force a single-day render without invoking the 'a day' long
        // article that long-style would use.
        expect(HumanRelativeFormatter.fromMilliseconds(-(25 * MILLISECONDS_PER_HOUR), { style: "short", capUnit: "days" })).toBe("1 day ago");
    });

    test("short-style day pluralisation applies in the future direction too", () =>
    {
        // The directional marker is applied by renderClassification
        // after renderQuantity has already inflected the noun — pin
        // both directions so a future refactor that splits these
        // paths can't regress one without the other.
        expect(HumanRelativeFormatter.fromMilliseconds(2 * MILLISECONDS_PER_DAY, { style: "short" })).toBe("in 2 days");
        expect(HumanRelativeFormatter.fromMilliseconds(25 * MILLISECONDS_PER_HOUR, { style: "short", capUnit: "days" })).toBe("in 1 day");
    });

    test("narrow style drops the space between value and unit", () =>
    {
        // Twitter-style chips; 'mo' for month avoids collision with
        // 'm' for minute.
        expect(HumanRelativeFormatter.fromMilliseconds(-(5 * MILLISECONDS_PER_MINUTE), { style: "narrow" })).toBe("5m ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-(3 * MILLISECONDS_PER_HOUR), { style: "narrow" })).toBe("3h ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-(2 * MILLISECONDS_PER_DAY), { style: "narrow" })).toBe("2d ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-(3 * MILLISECONDS_PER_MONTH), { style: "narrow" })).toBe("3mo ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-(3 * MILLISECONDS_PER_YEAR), { style: "narrow" })).toBe("3y ago");
    });

    test("short/narrow always use a numeric prefix — no 'a' / 'an' articles", () =>
    {
        // 45 min is the 'an hour' bucket — in long style. Short and
        // narrow must still produce "1 hr" / "1h" rather than
        // borrowing the article form.
        expect(HumanRelativeFormatter.fromMilliseconds(-(45 * MILLISECONDS_PER_MINUTE), { style: "short" })).toBe("1 hr ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-(45 * MILLISECONDS_PER_MINUTE), { style: "narrow" })).toBe("1h ago");
    });
});

describe("HumanRelativeFormatter.fromMilliseconds — capUnit option", () =>
{
    test("cap='days' renders a 60-day distance as days instead of months", () =>
    {
        // Without cap, 60 days promotes into months — 60/30.44 ≈ 2
        // rounded. With cap='days' it stays in days for "days since"
        // style audit displays.
        const sixtyDays = 60 * MILLISECONDS_PER_DAY;
        expect(HumanRelativeFormatter.fromMilliseconds(-sixtyDays)).toBe("2 months ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-sixtyDays, { capUnit: "days" })).toBe("60 days ago");
    });

    test("cap='hours' renders a 5-day distance as hours", () =>
    {
        const fiveDays = 5 * MILLISECONDS_PER_DAY;
        expect(HumanRelativeFormatter.fromMilliseconds(-fiveDays, { capUnit: "hours" })).toBe("120 hours ago");
    });

    test("cap='days' on a 5-hour distance does NOT promote upward — sub-cap units stay natural", () =>
    {
        // The cap is a ceiling, not a floor. Shouldn't render 5h as
        // "0 days ago" or similar.
        expect(HumanRelativeFormatter.fromMilliseconds(-(5 * MILLISECONDS_PER_HOUR), { capUnit: "days" })).toBe("5 hours ago");
    });

    test("capped output never uses the indefinite article — always numeric", () =>
    {
        // 45 minutes naturally renders "an hour ago"; with cap='minutes'
        // it must render "45 minutes ago" rather than promoting and
        // then back-rendering.
        expect(HumanRelativeFormatter.fromMilliseconds(-(45 * MILLISECONDS_PER_MINUTE), { capUnit: "minutes" })).toBe("45 minutes ago");
    });

    test("the cap respects the style variant", () =>
    {
        const sixtyDays = 60 * MILLISECONDS_PER_DAY;
        expect(HumanRelativeFormatter.fromMilliseconds(-sixtyDays, { capUnit: "days", style: "short" })).toBe("60 days ago");
        expect(HumanRelativeFormatter.fromMilliseconds(-sixtyDays, { capUnit: "days", style: "narrow" })).toBe("60d ago");
    });
});

describe("HumanRelativeFormatter.fromDays — calendar-relative phrasing", () =>
{
    test("0 days renders 'today' in every style", () =>
    {
        // Day-granularity overrides — these read more naturally than
        // 'just now' / 'a day ago' for a date.
        expect(HumanRelativeFormatter.fromDays(0)).toBe("today");
        expect(HumanRelativeFormatter.fromDays(0, { style: "short" })).toBe("today");
        expect(HumanRelativeFormatter.fromDays(0, { style: "narrow" })).toBe("today");
    });

    test("-1 day renders 'yesterday'; +1 day renders 'tomorrow'", () =>
    {
        expect(HumanRelativeFormatter.fromDays(-1)).toBe("yesterday");
        expect(HumanRelativeFormatter.fromDays(1)).toBe("tomorrow");
        expect(HumanRelativeFormatter.fromDays(-1, { style: "short" })).toBe("yesterday");
        expect(HumanRelativeFormatter.fromDays(1, { style: "narrow" })).toBe("tomorrow");
    });

    test("-2 days promotes into the multi-day bucket", () =>
    {
        // The single-day override only covers ±1; ±2 is plural.
        expect(HumanRelativeFormatter.fromDays(-2)).toBe("2 days ago");
        expect(HumanRelativeFormatter.fromDays(2)).toBe("in 2 days");
    });

    test("days bucket extends to 7 days before promoting to weeks", () =>
    {
        expect(HumanRelativeFormatter.fromDays(-6)).toBe("6 days ago");
        expect(HumanRelativeFormatter.fromDays(-7)).toBe("a week ago");
    });

    test("weeks bucket promotes to months at ~45 days", () =>
    {
        expect(HumanRelativeFormatter.fromDays(-21)).toBe("3 weeks ago");
        expect(HumanRelativeFormatter.fromDays(-45)).toBe("a month ago");
    });

    test("years bucket extends indefinitely at day granularity", () =>
    {
        // 365.2425 days ≈ a year — the formatter rounds to the
        // nearest year.
        expect(HumanRelativeFormatter.fromDays(-Math.round(AVERAGE_DAYS_PER_YEAR * 3))).toBe("3 years ago");
    });

    test("short-style days are pluralised through the fromDays path as well", () =>
    {
        // fromDays and fromMilliseconds share the same renderQuantity
        // tail, so the day-inflection fix applies to LocalDate's
        // toHumanRelative too. Pin both singular and plural here so
        // the day-granularity entry point keeps its own coverage.
        expect(HumanRelativeFormatter.fromDays(-3, { style: "short" })).toBe("3 days ago");
        expect(HumanRelativeFormatter.fromDays(3, { style: "short" })).toBe("in 3 days");
    });
});

describe("HumanRelativeFormatter.fromDays — capUnit at day granularity", () =>
{
    test("cap='days' on a 60-day distance keeps days even past the natural month promotion", () =>
    {
        expect(HumanRelativeFormatter.fromDays(-60, { capUnit: "days" })).toBe("60 days ago");
    });

    test("cap is ignored when natural answer is already smaller than the cap", () =>
    {
        // 'today' / 'yesterday' / 'tomorrow' are single words that
        // ignore the cap; the helper's docstring documents this
        // explicitly.
        expect(HumanRelativeFormatter.fromDays(0, { capUnit: "weeks" })).toBe("today");
        expect(HumanRelativeFormatter.fromDays(1, { capUnit: "weeks" })).toBe("tomorrow");
    });
});
