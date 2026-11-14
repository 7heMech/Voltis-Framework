import { Instant } from "@voltis/modules/DateTime/Instant";

/** `Bun.cron.parse`, typed: the occurrence strictly after `from`, or `null` when there is none. */
type CronParser = (expression: string, from: number, options: { readonly tz: string }) => Date | null;

/**
 * When one schedule entry comes due: a cron expression read in a time
 * zone. Bun's cron parser works out each occurrence, its time zone and
 * daylight-saving rules included, and only ever forwards: the occurrence
 * strictly after a given time. Nothing here arms a timer.
 *
 * The zone is always passed, since the parser's own default is the
 * system's zone, which differs from one machine to the next.
 */
export class ScheduleOccurrences
{
    public static readonly displayName: string = "ScheduleOccurrences";

    /**
     * How far back the most recent occurrence is looked for. The rarest
     * expression, the 29th of February, comes due at least every eight
     * years, so ten covers every expression that comes due at all.
     */
    public static readonly LOOK_BACK_LIMIT_MS: number = 10 * 366 * 24 * 60 * 60 * 1000;

    public constructor(
        public readonly expression: string,
        public readonly timeZone: string
    ) {}

    /** The first occurrence strictly after `instant`, or `null` when the expression never comes due again. */
    public nextAfter(instant: Instant): Instant | null
    {
        const nextMs = this.nextAfterMs(instant.toEpochMilliseconds());

        return nextMs === null ? null : Instant.fromEpochMilliseconds(nextMs);
    }

    /**
     * The most recent occurrence at or before `instant`, or `null` when
     * there is none within {@link LOOK_BACK_LIMIT_MS}, or since
     * `Instant.EARLIEST` when that is nearer.
     *
     * The parser only answers forwards, so this narrows in on the answer:
     * an occurrence lies between a time and `instant` exactly when the
     * time is before the most recent one, so halving the span finds it in
     * about forty steps, however dense or sparse the expression.
     */
    public latestAtOrBefore(instant: Instant): Instant | null
    {
        const upToMs = instant.toEpochMilliseconds();
        // The parser refuses a time before the date range, so the look-back
        // stops at its start.
        let beforeLatestMs = Math.max(
            upToMs - ScheduleOccurrences.LOOK_BACK_LIMIT_MS,
            Instant.EARLIEST.toEpochMilliseconds()
        );

        if (this.comesDueBetween(beforeLatestMs, upToMs) === false)
        {
            return null;
        }

        let atOrAfterLatestMs = upToMs;

        while (atOrAfterLatestMs - beforeLatestMs > 1)
        {
            const middleMs = beforeLatestMs + Math.floor((atOrAfterLatestMs - beforeLatestMs) / 2);

            if (this.comesDueBetween(middleMs, upToMs))
            {
                beforeLatestMs = middleMs;
            }
            else
            {
                atOrAfterLatestMs = middleMs;
            }
        }

        const latestMs = this.nextAfterMs(beforeLatestMs);

        return latestMs === null ? null : Instant.fromEpochMilliseconds(latestMs);
    }

    /** Whether an occurrence falls after `afterMs` and at or before `upToMs`. */
    private comesDueBetween(afterMs: number, upToMs: number): boolean
    {
        const nextMs = this.nextAfterMs(afterMs);

        return nextMs !== null && nextMs <= upToMs;
    }

    private nextAfterMs(afterMs: number): number | null
    {
        const parse = (Bun.cron as unknown as { readonly parse: CronParser }).parse;
        const next = parse(this.expression, afterMs, { tz: this.timeZone });

        return next === null ? null : next.getTime();
    }
}
