import { HumanRelativeStyle, type HumanRelativeUnit } from "#voltis/modules/DateTime/Types/HumanRelativeOptions";

const MILLISECONDS_PER_SECOND = 1_000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
const DAYS_PER_WEEK = 7;
const AVERAGE_DAYS_PER_YEAR = 365.2425;
const AVERAGE_DAYS_PER_MONTH = AVERAGE_DAYS_PER_YEAR / 12;

const MILLISECONDS_PER_MINUTE = MILLISECONDS_PER_SECOND * SECONDS_PER_MINUTE;
const MILLISECONDS_PER_HOUR = MILLISECONDS_PER_MINUTE * MINUTES_PER_HOUR;
const MILLISECONDS_PER_DAY = MILLISECONDS_PER_HOUR * HOURS_PER_DAY;
const MILLISECONDS_PER_WEEK = MILLISECONDS_PER_DAY * DAYS_PER_WEEK;
const MILLISECONDS_PER_MONTH = MILLISECONDS_PER_DAY * AVERAGE_DAYS_PER_MONTH;
const MILLISECONDS_PER_YEAR = MILLISECONDS_PER_DAY * AVERAGE_DAYS_PER_YEAR;

const DEFAULT_JUST_NOW_THRESHOLD_SECONDS = 5;

/**
 * Internal result of bucketing a distance. The formatter selects one
 * of these, optionally rewrites it for the `capUnit` ceiling, then
 * renders it through the style-specific string table.
 */
type Classification = {
    readonly value: number;
    readonly unit: HumanRelativeUnit;
    /**
     * Whether the rendered phrase uses an indefinite article in
     * `Long` style ("a minute" / "an hour"). Single-value buckets
     * (90s → "a minute") set this true; multi-value buckets
     * (3 minutes → "3 minutes") set it false. `Short` and `Narrow`
     * ignore this flag and always render a numeric prefix.
     */
    readonly useArticle: boolean;
};

/**
 * Renders a signed time distance as a human-readable relative phrase
 * ("5 minutes ago", "in 3 hours", "just now").
 *
 * English-only by design — the i18n decision was deferred per the
 * DateTime plan. The string table lives in this file so a future
 * locale-aware variant has one place to swap; for now the
 * single-locale shape keeps the v1 implementation simple, fast, and
 * dependency-free (no Intl.RelativeTimeFormat, no Luxon).
 *
 * Two entry points:
 *
 *  - {@link fromMilliseconds}: ms-precision distance, used by
 *    `Instant.toHumanRelative` and `ZonedDateTime.toHumanRelative`.
 *  - {@link fromDays}: day-precision distance, used by
 *    `LocalDate.toHumanRelative`. `LocalDate` has no sub-day
 *    resolution, so passing a millisecond distance would invent
 *    precision the source value doesn't have.
 */
export class HumanRelativeFormatter
{
    public static readonly displayName: string = "HumanRelativeFormatter";

    /**
     * Bucket order, smallest-first. Used for cap-unit comparison —
     * promoting beyond `capUnit` is forbidden, so the natural
     * classification gets clamped to this cap when applicable.
     */
    private static readonly UNIT_ORDER: readonly HumanRelativeUnit[] = [
        "seconds",
        "minutes",
        "hours",
        "days",
        "weeks",
        "months",
        "years",
    ];

    public static fromMilliseconds(
        diffMilliseconds: number,
        options: {
            readonly style?: HumanRelativeStyle;
            readonly capUnit?: HumanRelativeUnit;
            readonly justNowThresholdSeconds?: number;
        } = {}
    ): string
    {
        const style = options.style ?? HumanRelativeStyle.Long;
        const justNowThresholdMilliseconds = (options.justNowThresholdSeconds ?? DEFAULT_JUST_NOW_THRESHOLD_SECONDS) * MILLISECONDS_PER_SECOND;
        const absoluteMilliseconds = Math.abs(diffMilliseconds);
        const isFuture = diffMilliseconds > 0;

        if (absoluteMilliseconds < justNowThresholdMilliseconds)
        {
            return HumanRelativeFormatter.renderJustNow(isFuture, style);
        }

        const naturalClassification = HumanRelativeFormatter.classifyMilliseconds(absoluteMilliseconds);
        const cappedClassification = HumanRelativeFormatter.applyCap(naturalClassification, absoluteMilliseconds, options.capUnit);

        return HumanRelativeFormatter.renderClassification(cappedClassification, isFuture, style);
    }

    public static fromDays(
        diffDays: number,
        options: {
            readonly style?: HumanRelativeStyle;
            readonly capUnit?: Extract<HumanRelativeUnit, "days" | "weeks" | "months" | "years">;
        } = {}
    ): string
    {
        const style = options.style ?? HumanRelativeStyle.Long;

        // Calendar-relative phrasing for the three closest day
        // buckets — "today" / "yesterday" / "tomorrow" read more
        // naturally for a date than "just now" / "a day ago" / "in a
        // day". These three words have no meaningfully shorter form,
        // so they're used across all styles. The capUnit option is
        // ignored at this granularity (capping doesn't apply when
        // the natural answer is already a single word).
        if (diffDays === 0)
        {
            return "today";
        }
        if (diffDays === -1)
        {
            return "yesterday";
        }
        if (diffDays === 1)
        {
            return "tomorrow";
        }

        const absoluteDays = Math.abs(diffDays);
        const isFuture = diffDays > 0;

        const naturalClassification = HumanRelativeFormatter.classifyDays(absoluteDays);
        const cappedClassification = HumanRelativeFormatter.applyCap(
            naturalClassification,
            absoluteDays * MILLISECONDS_PER_DAY,
            options.capUnit
        );

        return HumanRelativeFormatter.renderClassification(cappedClassification, isFuture, style);
    }

    /**
     * Walks the threshold table for sub-day distances and returns the
     * natural classification (unit + value + singular-or-plural).
     */
    private static classifyMilliseconds(absoluteMilliseconds: number): Classification
    {
        const seconds = Math.round(absoluteMilliseconds / MILLISECONDS_PER_SECOND);

        if (seconds < 45)
        {
            return { value: seconds, unit: "seconds", useArticle: false };
        }
        if (seconds < 90)
        {
            return { value: 1, unit: "minutes", useArticle: true };
        }

        const minutes = Math.round(absoluteMilliseconds / MILLISECONDS_PER_MINUTE);

        if (minutes < 45)
        {
            return { value: minutes, unit: "minutes", useArticle: false };
        }
        if (minutes < 90)
        {
            return { value: 1, unit: "hours", useArticle: true };
        }

        const hours = Math.round(absoluteMilliseconds / MILLISECONDS_PER_HOUR);

        if (hours < 22)
        {
            return { value: hours, unit: "hours", useArticle: false };
        }
        if (hours < 36)
        {
            return { value: 1, unit: "days", useArticle: true };
        }

        const days = Math.round(absoluteMilliseconds / MILLISECONDS_PER_DAY);

        if (days < 7)
        {
            return { value: days, unit: "days", useArticle: false };
        }
        if (days < 14)
        {
            return { value: 1, unit: "weeks", useArticle: true };
        }
        if (days < 45)
        {
            return { value: Math.round(absoluteMilliseconds / MILLISECONDS_PER_WEEK), unit: "weeks", useArticle: false };
        }
        if (days < 60)
        {
            return { value: 1, unit: "months", useArticle: true };
        }

        const months = Math.round(absoluteMilliseconds / MILLISECONDS_PER_MONTH);

        if (months < 12)
        {
            return { value: months, unit: "months", useArticle: false };
        }
        if (months < 18)
        {
            return { value: 1, unit: "years", useArticle: true };
        }

        return { value: Math.round(absoluteMilliseconds / MILLISECONDS_PER_YEAR), unit: "years", useArticle: false };
    }

    /**
     * Day-granularity classification. Skips sub-day buckets; the
     * smallest natural output is `"1 day"`.
     */
    private static classifyDays(absoluteDays: number): Classification
    {
        if (absoluteDays === 1)
        {
            return { value: 1, unit: "days", useArticle: true };
        }
        if (absoluteDays < 7)
        {
            return { value: absoluteDays, unit: "days", useArticle: false };
        }
        if (absoluteDays < 14)
        {
            return { value: 1, unit: "weeks", useArticle: true };
        }
        if (absoluteDays < 45)
        {
            return { value: Math.round(absoluteDays / DAYS_PER_WEEK), unit: "weeks", useArticle: false };
        }
        if (absoluteDays < 60)
        {
            return { value: 1, unit: "months", useArticle: true };
        }

        const months = Math.round(absoluteDays / AVERAGE_DAYS_PER_MONTH);

        if (months < 12)
        {
            return { value: months, unit: "months", useArticle: false };
        }
        if (months < 18)
        {
            return { value: 1, unit: "years", useArticle: true };
        }

        return { value: Math.round(absoluteDays / AVERAGE_DAYS_PER_YEAR), unit: "years", useArticle: false };
    }

    /**
     * Clamps a natural classification to the cap. If the natural
     * unit is the cap or smaller, returns the classification
     * unchanged; otherwise re-renders the distance in the cap unit
     * (which never uses the indefinite article — capped output is
     * always explicitly numeric so feed UIs stay consistent).
     */
    private static applyCap(
        natural: Classification,
        absoluteMilliseconds: number,
        capUnit: HumanRelativeUnit | undefined
    ): Classification
    {
        if (capUnit === undefined)
        {
            return natural;
        }

        const naturalIndex = HumanRelativeFormatter.UNIT_ORDER.indexOf(natural.unit);
        const capIndex = HumanRelativeFormatter.UNIT_ORDER.indexOf(capUnit);

        if (naturalIndex <= capIndex)
        {
            return natural;
        }

        const value = HumanRelativeFormatter.roundToUnit(absoluteMilliseconds, capUnit);

        return { value: value, unit: capUnit, useArticle: false };
    }

    private static roundToUnit(absoluteMilliseconds: number, unit: HumanRelativeUnit): number
    {
        switch (unit)
        {
            case "seconds": return Math.round(absoluteMilliseconds / MILLISECONDS_PER_SECOND);
            case "minutes": return Math.round(absoluteMilliseconds / MILLISECONDS_PER_MINUTE);
            case "hours":   return Math.round(absoluteMilliseconds / MILLISECONDS_PER_HOUR);
            case "days":    return Math.round(absoluteMilliseconds / MILLISECONDS_PER_DAY);
            case "weeks":   return Math.round(absoluteMilliseconds / MILLISECONDS_PER_WEEK);
            case "months":  return Math.round(absoluteMilliseconds / MILLISECONDS_PER_MONTH);
            case "years":   return Math.round(absoluteMilliseconds / MILLISECONDS_PER_YEAR);
        }
    }

    private static renderJustNow(isFuture: boolean, style: HumanRelativeStyle): string
    {
        if (style === HumanRelativeStyle.Long)
        {
            return isFuture ? "in a moment" : "just now";
        }

        // Short and Narrow share the compact form.
        return isFuture ? "soon" : "now";
    }

    private static renderClassification(classification: Classification, isFuture: boolean, style: HumanRelativeStyle): string
    {
        const phrase = HumanRelativeFormatter.renderQuantity(classification, style);

        if (style === HumanRelativeStyle.Narrow)
        {
            // Narrow: omit the space between value/unit ("5m ago",
            // not "5 m ago"), but keep the directional marker.
            return isFuture ? `in ${phrase}` : `${phrase} ago`;
        }

        return isFuture ? `in ${phrase}` : `${phrase} ago`;
    }

    private static renderQuantity(classification: Classification, style: HumanRelativeStyle): string
    {
        const { value, unit, useArticle } = classification;
        const isSingular = value === 1;

        if (style === HumanRelativeStyle.Long)
        {
            const noun = HumanRelativeFormatter.LONG_UNIT_NAMES[unit][isSingular ? "singular" : "plural"];

            if (useArticle && isSingular)
            {
                const article = unit === "hours" ? "an" : "a";
                return `${article} ${noun}`;
            }

            return `${value} ${noun}`;
        }

        if (style === HumanRelativeStyle.Short)
        {
            const shortEntry = HumanRelativeFormatter.SHORT_UNIT_NAMES[unit];
            const noun = typeof shortEntry === "string"
                ? shortEntry
                : shortEntry[isSingular ? "singular" : "plural"];
            return `${value} ${noun}`;
        }

        const noun = HumanRelativeFormatter.NARROW_UNIT_NAMES[unit];
        return `${value}${noun}`;
    }

    /**
     * Singular and plural noun forms for the long style. Looked up by
     * unit and inflected by `value === 1`.
     */
    private static readonly LONG_UNIT_NAMES: Record<HumanRelativeUnit, { singular: string; plural: string }> = {
        seconds: { singular: "second", plural: "seconds" },
        minutes: { singular: "minute", plural: "minutes" },
        hours:   { singular: "hour",   plural: "hours"   },
        days:    { singular: "day",    plural: "days"    },
        weeks:   { singular: "week",   plural: "weeks"   },
        months:  { singular: "month",  plural: "months"  },
        years:   { singular: "year",   plural: "years"   },
    };

    /**
     * Short-style abbreviations. Conventional abbreviations (sec/min/
     * hr/wk/mo/yr) are not pluralised — "5 min ago" / "3 hr ago" match
     * the dense-feed UI norm where the clipped form is universally
     * read as either singular or plural in context. `day` is the one
     * exception: it is the full word rather than an abbreviation, so
     * it inflects naturally to `days` for values other than 1.
     */
    private static readonly SHORT_UNIT_NAMES: Record<HumanRelativeUnit, string | { readonly singular: string; readonly plural: string }> = {
        seconds: "sec",
        minutes: "min",
        hours:   "hr",
        days:    { singular: "day", plural: "days" },
        weeks:   "wk",
        months:  "mo",
        years:   "yr",
    };

    /**
     * Narrow-style abbreviations — single letter where unambiguous,
     * `mo` for month to avoid collision with `m` (minute). Twitter
     * timestamp style.
     */
    private static readonly NARROW_UNIT_NAMES: Record<HumanRelativeUnit, string> = {
        seconds: "s",
        minutes: "m",
        hours:   "h",
        days:    "d",
        weeks:   "w",
        months:  "mo",
        years:   "y",
    };
}
