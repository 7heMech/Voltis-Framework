import { Weekday } from "@voltis/modules/DateTime/Types/Weekday";
import type { ScheduleDraft } from "@voltis/modules/Queue/Scheduling/Internal/ScheduleDraft";

/** A month, and the most days it can have: 29 for February. */
type MonthLength = {
    readonly month: number;
    readonly longestDay: number;
};

/**
 * One schedule entry, as a module declares it: `schedule.job(...)` hands
 * it back, and the entry is finished by giving it a frequency.
 *
 * ```ts
 * schedule.job(SyncCalendarJob).everyFiveMinutes();
 * schedule.job(SendDigestJob, { audience: "subscribers" }).dailyAt("09:00").timezone("Europe/London");
 * schedule.job(SendInvoiceRemindersJob).weeklyOn([Weekday.Monday, Weekday.Thursday], "08:00");
 * schedule.job(AnnualReportJob).yearlyOn(1, 1, "09:00");
 * schedule.job(SendWeeklyReportJob).cron("30 8 * * 1");
 * ```
 *
 * An entry has one frequency, read in one time zone: the one `timezone()`
 * names, or the application's `app.timezone`. A time of day is "HH:MM" on
 * the 24-hour clock. `weeklyOn()`, `monthlyOn()` and `yearlyOn()` take
 * one weekday, day or month, or a list of them, all run at the same time;
 * the order of a list does not matter.
 *
 * An entry set for a time of day still runs once on a day its zone's
 * clocks change. A time the change skips, such as 01:30 in London when
 * the clocks go forward, runs later by the length of the gap, at 02:30.
 * A time the change repeats, such as 01:30 when the clocks go back, runs
 * once, the first time it comes. An entry that runs every few minutes
 * carries on through both changes, the repeated hour included.
 *
 * Every call is checked as it is made, at boot, and a refused one throws
 * `ScheduleDefinitionError`, naming the module and the job.
 */
export class ScheduledJob
{
    public static readonly displayName: string = "ScheduledJob";

    private static readonly TIME_OF_DAY_PATTERN: RegExp = /^(?<hour>[01]\d|2[0-3]):(?<minute>[0-5]\d)$/u;

    /**
     * The most days each month can have, January first: February's is 29,
     * the day a leap year adds.
     */
    private static readonly LONGEST_DAY_OF_MONTH: readonly number[] = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

    /** A weekday as a cron expression numbers it, Sunday being 0. */
    private static readonly CRON_WEEKDAY_NUMBERS: Readonly<Record<Weekday, number>> = {
        [Weekday.Sunday]: 0,
        [Weekday.Monday]: 1,
        [Weekday.Tuesday]: 2,
        [Weekday.Wednesday]: 3,
        [Weekday.Thursday]: 4,
        [Weekday.Friday]: 5,
        [Weekday.Saturday]: 6,
    };

    public constructor(private readonly draft: ScheduleDraft) {}

    public everyMinute(): this
    {
        return this.withFrequency("* * * * *", "everyMinute()");
    }

    public everyFiveMinutes(): this
    {
        return this.withFrequency("*/5 * * * *", "everyFiveMinutes()");
    }

    public everyTenMinutes(): this
    {
        return this.withFrequency("*/10 * * * *", "everyTenMinutes()");
    }

    public everyFifteenMinutes(): this
    {
        return this.withFrequency("*/15 * * * *", "everyFifteenMinutes()");
    }

    public everyThirtyMinutes(): this
    {
        return this.withFrequency("*/30 * * * *", "everyThirtyMinutes()");
    }

    /** Every hour, on the hour. */
    public hourly(): this
    {
        return this.withFrequency("0 * * * *", "hourly()");
    }

    /** Every hour, at `minute` past it: a whole number from 0 to 59. */
    public hourlyAt(minute: number): this
    {
        if (Number.isSafeInteger(minute) === false || minute < 0 || minute > 59)
        {
            throw this.draft.refusal("invalid-time", "hourlyAt() takes the minute past the hour, a whole number from 0 to 59.");
        }

        return this.withFrequency(`${minute} * * * *`, "hourlyAt()");
    }

    /** Every day, at midnight. */
    public daily(): this
    {
        return this.withFrequency("0 0 * * *", "daily()");
    }

    /** Every day, at `time`. */
    public dailyAt(time: string): this
    {
        const { hour, minute } = this.readTimeOfDay(time, "dailyAt()");

        return this.withFrequency(`${minute} ${hour} * * *`, "dailyAt()");
    }

    /** Monday to Friday, at midnight. */
    public weekdays(): this
    {
        return this.withFrequency("0 0 * * 1-5", "weekdays()");
    }

    /** Monday to Friday, at `time`. */
    public weekdaysAt(time: string): this
    {
        const { hour, minute } = this.readTimeOfDay(time, "weekdaysAt()");

        return this.withFrequency(`${minute} ${hour} * * 1-5`, "weekdaysAt()");
    }

    /**
     * Every week, on each of `weekdays` at `time`: one `Weekday`, or a list
     * of them, such as `[Weekday.Monday, Weekday.Wednesday]`.
     */
    public weeklyOn(weekdays: Weekday | readonly Weekday[], time: string): this
    {
        const givenWeekdays = this.readOneOrMore(weekdays, "weeklyOn()", "weekday").map((value) => this.readWeekday(value));

        this.requireEachOnce(givenWeekdays, "weeklyOn()", "weekday");

        const weekdayField = ScheduledJob.cronListOf(givenWeekdays.map((weekday) => ScheduledJob.CRON_WEEKDAY_NUMBERS[weekday]));
        const { hour, minute } = this.readTimeOfDay(time, "weeklyOn()");

        return this.withFrequency(`${minute} ${hour} * * ${weekdayField}`, "weeklyOn()");
    }

    /**
     * Every month, on each of `daysOfMonth` at `time`: one day, a whole
     * number from 1 to 31, or a list of them, such as `[1, 15]`. A month
     * without a given day has no run on it: the 31st runs in seven months
     * of the year.
     */
    public monthlyOn(daysOfMonth: number | readonly number[], time: string): this
    {
        const days = this.readOneOrMore(daysOfMonth, "monthlyOn()", "day").map((value) => this.readDayOfMonth(value));

        this.requireEachOnce(days, "monthlyOn()", "day");

        const { hour, minute } = this.readTimeOfDay(time, "monthlyOn()");

        return this.withFrequency(`${minute} ${hour} ${ScheduledJob.cronListOf(days)} * *`, "monthlyOn()");
    }

    /**
     * Every year, on `dayOfMonth` of each of `months` at `time`. A month is
     * a whole number from 1, January, to 12, December, as `LocalDate`
     * numbers months, and `months` is one of them or a list, such as
     * `[1, 7]`. The day must be one that every month given has. The 29th
     * of February runs in leap years only.
     */
    public yearlyOn(months: number | readonly number[], dayOfMonth: number, time: string): this
    {
        const monthNumbers = this.readOneOrMore(months, "yearlyOn()", "month").map((value) => this.readMonth(value));

        this.requireEachOnce(monthNumbers, "yearlyOn()", "month");

        const shortestMonth = ScheduledJob.shortestOf(monthNumbers);

        if (ScheduledJob.isWholeNumberWithin(dayOfMonth, 1, shortestMonth.longestDay) === false)
        {
            throw this.draft.refusal(
                "invalid-time",
                monthNumbers.length === 1
                    ? `yearlyOn() takes a day that month ${shortestMonth.month} has, a whole number from 1 to ${shortestMonth.longestDay}.`
                    : `yearlyOn() takes a day that every month given has, a whole number from 1 to ` +
                      `${shortestMonth.longestDay}, the most that month ${shortestMonth.month} has.`
            );
        }

        const { hour, minute } = this.readTimeOfDay(time, "yearlyOn()");

        return this.withFrequency(`${minute} ${hour} ${dayOfMonth} ${ScheduledJob.cronListOf(monthNumbers)} *`, "yearlyOn()");
    }

    /**
     * A cron expression of five fields: minute, hour, day of the month,
     * month and weekday. The finest it can ask for is every minute. When
     * both its day fields are given, it runs on a day matching either.
     */
    public cron(expression: string): this
    {
        if (typeof expression !== "string")
        {
            throw this.draft.refusal("invalid-expression", "cron() takes a cron expression as a string, such as \"0 9 * * *\".");
        }

        return this.withFrequency(expression, "cron()");
    }

    /**
     * The IANA time zone the entry's frequency is read in, such as
     * `Europe/London`. Without it, the application's `app.timezone`.
     */
    public timezone(name: string): this
    {
        this.draft.chooseTimeZone(name);

        return this;
    }

    private withFrequency(expression: string, givenThrough: string): this
    {
        this.draft.chooseFrequency(expression, givenThrough);

        return this;
    }

    /**
     * One value, or a list of them, as a list: an empty list is refused.
     * The caller judges each value.
     */
    private readOneOrMore(given: unknown, givenThrough: string, describedAs: string): readonly unknown[]
    {
        const values: readonly unknown[] = Array.isArray(given) ? Array.from(given as readonly unknown[]) : [given];

        if (values.length === 0)
        {
            throw this.draft.refusal("invalid-time", `${givenThrough} was given an empty list. Give at least one ${describedAs}.`);
        }

        return values;
    }

    private readWeekday(value: unknown): Weekday
    {
        if (typeof value !== "string" || Object.hasOwn(ScheduledJob.CRON_WEEKDAY_NUMBERS, value) === false)
        {
            throw this.draft.refusal(
                "invalid-time",
                "weeklyOn() takes a Weekday, such as Weekday.Monday, or a list of them, then a time."
            );
        }

        return value as Weekday;
    }

    private readDayOfMonth(value: unknown): number
    {
        if (ScheduledJob.isWholeNumberWithin(value, 1, 31) === false)
        {
            throw this.draft.refusal(
                "invalid-time",
                "monthlyOn() takes the day of the month, a whole number from 1 to 31, or a list of them, then a time."
            );
        }

        return value as number;
    }

    private readMonth(value: unknown): number
    {
        if (ScheduledJob.isWholeNumberWithin(value, 1, 12) === false)
        {
            throw this.draft.refusal(
                "invalid-time",
                "yearlyOn() takes the month, a whole number from 1 (January) to 12 (December), or a list of them, " +
                "then the day of the month and a time."
            );
        }

        return value as number;
    }

    /** Refuses a list that gives the same value twice, naming it. */
    private requireEachOnce(values: readonly (string | number)[], givenThrough: string, describedAs: string): void
    {
        const seen = new Set<string | number>();

        for (const value of values)
        {
            if (seen.has(value))
            {
                throw this.draft.refusal("invalid-time", `${givenThrough} was given the ${describedAs} ${value} twice. Give each once.`);
            }

            seen.add(value);
        }
    }

    /**
     * A cron field listing `cronNumbers`, smallest first, so the order a
     * list was written in never makes it another entry.
     */
    private static cronListOf(cronNumbers: readonly number[]): string
    {
        return [...cronNumbers].sort((first, second) => first - second).join(",");
    }

    /** The month of `months`, a list of at least one, with the fewest days. */
    private static shortestOf(months: readonly number[]): MonthLength
    {
        const firstMonth = months[0] as number;
        let shortest: MonthLength = { month: firstMonth, longestDay: ScheduledJob.longestDayOf(firstMonth) };

        for (const month of months)
        {
            const longestDay = ScheduledJob.longestDayOf(month);

            if (longestDay < shortest.longestDay)
            {
                shortest = { month, longestDay };
            }
        }

        return shortest;
    }

    private static longestDayOf(month: number): number
    {
        return ScheduledJob.LONGEST_DAY_OF_MONTH[month - 1] as number;
    }

    private static isWholeNumberWithin(value: unknown, lowest: number, highest: number): boolean
    {
        return typeof value === "number" && Number.isSafeInteger(value) && value >= lowest && value <= highest;
    }

    /** A time as its hour and minute, without leading zeroes, as a cron expression writes them. */
    private readTimeOfDay(time: unknown, givenThrough: string): { readonly hour: number; readonly minute: number }
    {
        const match = typeof time === "string" ? ScheduledJob.TIME_OF_DAY_PATTERN.exec(time) : null;

        if (match === null || match.groups === undefined)
        {
            throw this.draft.refusal(
                "invalid-time",
                `${givenThrough} takes a time of day as "HH:MM" on the 24-hour clock, from "00:00" to "23:59".`
            );
        }

        return { hour: Number(match.groups["hour"]), minute: Number(match.groups["minute"]) };
    }
}
