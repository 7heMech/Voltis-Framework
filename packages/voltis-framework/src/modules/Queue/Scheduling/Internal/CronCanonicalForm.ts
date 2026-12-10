/** `Bun.cron.parse`, typed: the occurrence strictly after `from`, or `null` when there is none. */
type CronParser = (expression: string, from: number, options: { readonly tz: string }) => Date | null;

/** The five fields of a cron expression, as written. */
type CronFields = readonly [minute: string, hour: string, dayOfMonth: string, month: string, dayOfWeek: string];

/**
 * One text for every cron expression that comes due at the same wall-clock
 * times, so two schedule entries whose expressions are written differently
 * but mean the same, such as `0 9 * * 1` and `0 9 * * MON`, are seen to be
 * one entry. Everything Bun accepts is covered: names of days and months in
 * any case, Sunday as 0 or 7, nicknames such as `@daily`, lists in any
 * order, ranges, steps, and leading zeros.
 *
 * Bun is asked which values each field matches, one field at a time, in
 * an expression whose other fields each match every value or one fixed
 * value, so this never reads a field's grammar itself and cannot disagree
 * with Bun about what a field means. The days are then put in one
 * form, by Bun's own rule: a day field written as exactly `*` is not used,
 * and when neither day field is `*`, a day matches when either field does.
 * A day of the month no month in the expression has, such as the 31st in
 * April, never matches, so it is left out, as is a month in which none of
 * the expression's days of the month falls.
 *
 * An expression that is not five fields once its nickname is expanded, a
 * nickname Bun added after 1.4.5 say, keeps its own text, with its spacing
 * made even, as its form: such an entry is then the same entry only as one
 * written alike. Every expression Bun 1.4.5 accepts is taken apart.
 */
export class CronCanonicalForm
{
    public static readonly displayName: string = "CronCanonicalForm";

    /** Each nickname Bun accepts, and the five fields it stands for. */
    private static readonly NICKNAMES: Readonly<Record<string, string>> = {
        "@yearly": "0 0 1 1 *",
        "@annually": "0 0 1 1 *",
        "@monthly": "0 0 1 * *",
        "@weekly": "0 0 * * 0",
        "@daily": "0 0 * * *",
        "@midnight": "0 0 * * *",
        "@hourly": "0 * * * *",
    };

    /** The most days each month has, February's in a leap year. */
    private static readonly LONGEST_MONTH_LENGTHS: readonly number[] = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

    /**
     * A Monday at midnight, UTC, at the start of a 31-day month in a year
     * of twelve whole months: each field is asked about from here.
     */
    private static readonly FIELD_PROBE_START_MS: number = Date.UTC(2001, 0, 1);

    private static readonly MINUTE_MS: number = 60_000;

    private static readonly HOUR_MS: number = 60 * CronCanonicalForm.MINUTE_MS;

    private static readonly DAY_MS: number = 24 * CronCanonicalForm.HOUR_MS;

    /** The canonical form of `expression`, which Bun has already accepted. */
    public static of(expression: string): string
    {
        const writtenEvenly = expression.trim().split(/\s+/u).join(" ");
        const fields = CronCanonicalForm.fieldsOf(writtenEvenly);

        if (fields === null)
        {
            return `as-written:${writtenEvenly}`;
        }

        return CronCanonicalForm.formOf(fields);
    }

    private static fieldsOf(writtenEvenly: string): CronFields | null
    {
        const expanded = CronCanonicalForm.NICKNAMES[writtenEvenly.toLowerCase()] ?? writtenEvenly;
        const fields = expanded.split(" ");

        if (fields.length !== 5)
        {
            return null;
        }

        return fields as unknown as CronFields;
    }

    private static formOf(fields: CronFields): string
    {
        const [minuteField, hourField, dayOfMonthField, monthField, dayOfWeekField] = fields;
        const minutes = CronCanonicalForm.valuesMatched(
            `${minuteField} * * * *`,
            CronCanonicalForm.HOUR_MS,
            (at) => at.getUTCMinutes()
        );
        const hours = CronCanonicalForm.valuesMatched(
            `0 ${hourField} * * *`,
            CronCanonicalForm.DAY_MS,
            (at) => at.getUTCHours()
        );
        const months = CronCanonicalForm.valuesMatched(
            `0 0 1 ${monthField} *`,
            365 * CronCanonicalForm.DAY_MS,
            (at) => at.getUTCMonth() + 1
        );
        const daysOfMonth = CronCanonicalForm.valuesMatched(
            `0 0 ${dayOfMonthField} * *`,
            31 * CronCanonicalForm.DAY_MS,
            (at) => at.getUTCDate()
        );
        const daysOfWeek = CronCanonicalForm.valuesMatched(
            `0 0 * * ${dayOfWeekField}`,
            7 * CronCanonicalForm.DAY_MS,
            (at) => at.getUTCDay()
        );
        const days = CronCanonicalForm.dayFormOf(
            months,
            daysOfMonth,
            daysOfWeek,
            dayOfMonthField === "*",
            dayOfWeekField === "*"
        );

        return [
            `minutes=${CronCanonicalForm.listOf(minutes, 60)}`,
            `hours=${CronCanonicalForm.listOf(hours, 24)}`,
            `months=${CronCanonicalForm.listOf(days.months, 12)}`,
            `days=${days.days}`,
        ].join("|");
    }

    /**
     * Which days match, and in which months, in one form. A day field
     * written `*` is not used; with both used, a day matches when either
     * does.
     */
    private static dayFormOf(
        months: readonly number[],
        daysOfMonth: readonly number[],
        daysOfWeek: readonly number[],
        isDayOfMonthUnused: boolean,
        isDayOfWeekUnused: boolean
    ): { readonly months: readonly number[]; readonly days: string }
    {
        const everyWeekday = daysOfWeek.length === 7;
        const longestDay = Math.max(...months.map((month) => CronCanonicalForm.lengthOfLongest(month)));
        const possibleDaysOfMonth = daysOfMonth.filter((dayOfMonth) => dayOfMonth <= longestDay);
        const isEveryDayOfMonth = possibleDaysOfMonth.length === longestDay;

        if (isDayOfMonthUnused && isDayOfWeekUnused)
        {
            return { months: months, days: "every" };
        }

        if (isDayOfMonthUnused)
        {
            return { months: months, days: everyWeekday ? "every" : `weekdays:${daysOfWeek.join(",")}` };
        }

        if (isDayOfWeekUnused)
        {
            // A month in which none of the days falls never comes due.
            const monthsThatComeDue = months.filter((month) =>
                possibleDaysOfMonth.some((dayOfMonth) => dayOfMonth <= CronCanonicalForm.lengthOfLongest(month))
            );
            const longestDueDay = Math.max(
                ...monthsThatComeDue.map((month) => CronCanonicalForm.lengthOfLongest(month))
            );
            const dueDaysOfMonth = possibleDaysOfMonth.filter((dayOfMonth) => dayOfMonth <= longestDueDay);

            return {
                months: monthsThatComeDue,
                days: dueDaysOfMonth.length === longestDueDay ? "every" : `dates:${dueDaysOfMonth.join(",")}`,
            };
        }

        if (everyWeekday || isEveryDayOfMonth)
        {
            return { months: months, days: "every" };
        }

        if (possibleDaysOfMonth.length === 0)
        {
            return { months: months, days: `weekdays:${daysOfWeek.join(",")}` };
        }

        return { months: months, days: `dates:${possibleDaysOfMonth.join(",")}|weekdays:${daysOfWeek.join(",")}` };
    }

    /**
     * The values `unitOf` reads off each occurrence of `expression` within
     * `spanMs` of the probe's start, ascending.
     */
    private static valuesMatched(
        expression: string,
        spanMs: number,
        unitOf: (at: Date) => number
    ): readonly number[]
    {
        const parse = (Bun.cron as unknown as { readonly parse: CronParser }).parse;
        const fromMs = CronCanonicalForm.FIELD_PROBE_START_MS;
        const values = new Set<number>();
        let afterMs = fromMs - 1;

        for (;;)
        {
            const next = parse(expression, afterMs, { tz: "UTC" });

            if (next === null || next.getTime() >= fromMs + spanMs)
            {
                break;
            }

            values.add(unitOf(next));
            afterMs = next.getTime();
        }

        return [...values].sort((first, second) => first - second);
    }

    /** The most days `month`, from 1 to 12, has: February's in a leap year. */
    private static lengthOfLongest(month: number): number
    {
        return CronCanonicalForm.LONGEST_MONTH_LENGTHS[month - 1] ?? 0;
    }

    /** `*` for every value a field can hold, else the values, ascending. */
    private static listOf(values: readonly number[], countOfEveryValue: number): string
    {
        return values.length === countOfEveryValue ? "*" : values.join(",");
    }
}
