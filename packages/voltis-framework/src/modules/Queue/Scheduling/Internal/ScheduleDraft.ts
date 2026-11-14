import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { ZonedDateTime } from "@voltis/modules/DateTime/ZonedDateTime";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { ScheduleDefinitionError } from "@voltis/modules/Queue/Errors/ScheduleDefinitionError";
import { ScheduleTaskKey } from "@voltis/modules/Queue/Scheduling/Internal/ScheduleTaskKey";
import { ScheduleOccurrences } from "@voltis/modules/Queue/Scheduling/ScheduleOccurrences";
import type { ScheduleDefinitionReason } from "@voltis/modules/Queue/Scheduling/Types/ScheduleDefinitionReason";
import type { ScheduleEntry } from "@voltis/modules/Queue/Scheduling/Types/ScheduleEntry";
import type { QueueableWork } from "@voltis/modules/Queue/Types/QueueableWork";

/**
 * One schedule entry while it is being declared: the work it queues,
 * already checked, and the frequency and time zone its `ScheduledJob`
 * builder gives it. The registry turns it into a `ScheduleEntry` once
 * every module's hook has returned, which is where an entry given no
 * frequency is found.
 */
export class ScheduleDraft
{
    public static readonly displayName: string = "ScheduleDraft";

    /** A zone every runtime knows, used to judge an expression apart from its zone. */
    private static readonly REFERENCE_TIME_ZONE: string = "UTC";

    private static readonly REFERENCE_INSTANT: Instant = Instant.fromEpochMilliseconds(0);

    private expression: string | null = null;

    /** The builder method that gave the entry its frequency, for a refusal's message. */
    private frequencyGivenThrough: string | null = null;

    private timeZone: string | null = null;

    public constructor(
        public readonly work: QueueableWork,

        /** The job's class when the container's graph validation should walk it, or `null` for one of the framework's own. */
        public readonly validatedJobClass: ServiceConstructor | null,

        public readonly declaredBy: string,
        private readonly isRegistrationOpen: () => boolean
    ) {}

    /** Gives the entry its frequency, as a cron expression, once. */
    public chooseFrequency(expression: string, givenThrough: string): void
    {
        this.requireRegistrationOpen();

        if (this.frequencyGivenThrough !== null)
        {
            throw this.refusal(
                "second-frequency",
                `it was given a frequency twice, through ${this.frequencyGivenThrough} and then ${givenThrough}. ` +
                "An entry has one frequency; declare a second entry for a second one."
            );
        }

        try
        {
            // Any fixed time serves: whether an expression can be read does
            // not depend on when it is asked.
            new ScheduleOccurrences(expression, ScheduleDraft.REFERENCE_TIME_ZONE).nextAfter(ScheduleDraft.REFERENCE_INSTANT);
        }
        catch (parseFailure)
        {
            throw this.refusal(
                "invalid-expression",
                "its cron expression cannot be read. An expression has five fields: minute, hour, day of the month, " +
                `month and weekday. ${ScheduleDraft.describeFailure(parseFailure)}`,
                parseFailure
            );
        }

        this.expression = expression;
        this.frequencyGivenThrough = givenThrough;
    }

    /** Gives the entry the time zone its frequency is read in, once. */
    public chooseTimeZone(timeZone: unknown): void
    {
        this.requireRegistrationOpen();

        if (this.timeZone !== null)
        {
            throw this.refusal("second-timezone", "it was given a time zone twice. An entry is read in one zone.");
        }

        this.timeZone = this.requireKnownTimeZone(timeZone, "its time zone");
    }

    /**
     * The entry, complete. `defaultTimeZone` is the application's own, read
     * when the entry names none, and `now` is where the check that it ever
     * comes due starts from.
     */
    public toEntry(defaultTimeZone: string | null, now: Instant): ScheduleEntry
    {
        if (this.expression === null)
        {
            throw this.refusal(
                "no-frequency",
                "it was given no frequency, so it would never run. End the entry with one, such as .hourly(), " +
                ".dailyAt(\"09:00\") or .cron(\"0 9 * * *\")."
            );
        }

        const occurrences = new ScheduleOccurrences(this.expression, this.resolveTimeZone(defaultTimeZone));
        let nextOccurrence: Instant | null;

        try
        {
            nextOccurrence = occurrences.nextAfter(now);
        }
        catch (parseFailure)
        {
            throw this.refusal(
                "invalid-timezone",
                `its time zone '${occurrences.timeZone}' is not one this runtime can read a schedule in. ` +
                ScheduleDraft.describeFailure(parseFailure),
                parseFailure
            );
        }

        if (nextOccurrence === null)
        {
            throw this.refusal(
                "no-future-run",
                `its expression '${this.expression}' never comes due, as a day no month has never does.`
            );
        }

        return {
            taskKey: ScheduleTaskKey.of(this.work, occurrences),
            work: this.work,
            occurrences: occurrences,
            declaredBy: this.declaredBy,
        };
    }

    /** A refusal of this entry, naming what declared it and its job. */
    public refusal(reason: ScheduleDefinitionReason, detail: string, cause?: unknown): ScheduleDefinitionError
    {
        return new ScheduleDefinitionError(
            reason,
            this.declaredBy,
            `for the entry of ${this.work.className}, ${detail}`,
            cause === undefined ? undefined : { cause: cause }
        );
    }

    private resolveTimeZone(defaultTimeZone: string | null): string
    {
        if (this.timeZone !== null)
        {
            return this.timeZone;
        }

        if (defaultTimeZone === null)
        {
            throw this.refusal(
                "invalid-timezone",
                "it names no time zone, and the application declares no default in 'app.timezone'. Give the entry " +
                "one with .timezone(), or set APP_TIMEZONE."
            );
        }

        return this.requireKnownTimeZone(defaultTimeZone, "the application's default time zone, 'app.timezone',");
    }

    private requireKnownTimeZone(timeZone: unknown, describedAs: string): string
    {
        if (typeof timeZone !== "string")
        {
            throw this.refusal("invalid-timezone", `${describedAs} must be an IANA time zone name, such as 'Europe/London'.`);
        }

        try
        {
            ZonedDateTime.assertValidZone(timeZone);
        }
        catch (zoneFailure)
        {
            throw this.refusal(
                "invalid-timezone",
                `${describedAs} is not a known IANA time zone. Use a name such as 'Europe/London' or 'UTC'.`,
                zoneFailure
            );
        }

        return timeZone;
    }

    private requireRegistrationOpen(): void
    {
        if (this.isRegistrationOpen() === false)
        {
            throw this.refusal(
                "registration-closed",
                "it was changed after schedule registration closed. Schedules are declared only inside a module's " +
                "schedule() hook, which runs once while the application boots."
            );
        }
    }

    private static describeFailure(failure: unknown): string
    {
        return ThrownValueDescriber.messageOf(failure);
    }
}
