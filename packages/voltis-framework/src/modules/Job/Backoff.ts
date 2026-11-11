import { Duration } from "@voltis/modules/DateTime/Duration";
import { InvalidBackoffError } from "@voltis/modules/Job/Errors/InvalidBackoffError";
import { JobProtocol } from "@voltis/modules/Job/JobProtocol";
import type { BackoffPlainData } from "@voltis/modules/Job/Types/BackoffPlainData";

/**
 * How long a job waits before its next attempt.
 *
 * ```ts
 * Backoff.fixed(Duration.ofMinutes(5));
 * Backoff.exponential({ from: Duration.ofSeconds(30), upTo: Duration.ofHours(1) });
 * ```
 *
 * `fixed()` waits the same each time. `exponential()` doubles the wait
 * after each failed attempt, and stops growing at `upTo`: 30 seconds, then
 * 1 minute, then 2, and so on.
 *
 * Every wait must have a fixed length, so a duration in months or years
 * is refused. A wait becomes a date on the queued job's row, not a timer,
 * so it has no upper bound.
 */
export class Backoff
{
    public static readonly displayName: string = "Backoff";

    public readonly [JobProtocol.BACKOFF_BRAND]: true = true;

    private constructor(private readonly plainData: BackoffPlainData) {}

    /** Waits `every` between attempts. Zero retries at once. */
    public static fixed(every: Duration): Backoff
    {
        const everyMs = Backoff.millisecondsOf(every, "every");

        return new Backoff({ kind: "fixed", everyMs: everyMs });
    }

    /**
     * Waits `from` after the first failed attempt, doubling each time, up
     * to `upTo`.
     */
    public static exponential(options: { readonly from: Duration; readonly upTo: Duration }): Backoff
    {
        const fromMs = Backoff.millisecondsOf(options.from, "from");
        const upToMs = Backoff.millisecondsOf(options.upTo, "upTo");

        if (fromMs === 0)
        {
            throw new InvalidBackoffError("from must be longer than zero, since doubling zero never grows.");
        }

        if (upToMs < fromMs)
        {
            throw new InvalidBackoffError("upTo must be at least as long as from.");
        }

        return new Backoff({ kind: "exponential", fromMs: fromMs, upToMs: upToMs });
    }

    /**
     * Rebuilds one from a stored row's data, every field checked, since a
     * row comes from outside the process.
     */
    public static fromPlainData(data: unknown): Backoff
    {
        if (typeof data !== "object" || data === null)
        {
            throw new InvalidBackoffError("the stored backoff is not an object.");
        }

        const kind = Reflect.get(data, "kind");

        if (kind === "fixed")
        {
            return new Backoff({ kind: "fixed", everyMs: Backoff.storedMilliseconds(Reflect.get(data, "everyMs"), "everyMs") });
        }

        if (kind === "exponential")
        {
            const fromMs = Backoff.storedMilliseconds(Reflect.get(data, "fromMs"), "fromMs");
            const upToMs = Backoff.storedMilliseconds(Reflect.get(data, "upToMs"), "upToMs");

            if (fromMs === 0 || upToMs < fromMs)
            {
                throw new InvalidBackoffError("the stored exponential backoff's bounds are out of order.");
            }

            return new Backoff({ kind: "exponential", fromMs: fromMs, upToMs: upToMs });
        }

        throw new InvalidBackoffError("the stored backoff has an unknown kind.");
    }

    /** Whether `value` is a `Backoff`, from this bundle copy or another. */
    public static isBackoff(value: unknown): value is Backoff
    {
        return typeof value === "object" && value !== null && Reflect.get(value, JobProtocol.BACKOFF_BRAND) === true;
    }

    /** The wait after failed attempt number `attempt`, the first being 1. */
    public delayForAttempt(attempt: number): Duration
    {
        if (Number.isSafeInteger(attempt) === false || attempt < 1)
        {
            throw new InvalidBackoffError("an attempt number must be a positive integer.");
        }

        if (this.plainData.kind === "fixed")
        {
            return Duration.ofMilliseconds(this.plainData.everyMs);
        }

        // A large attempt doubles past the safe range into Infinity, which
        // the minimum turns back into the ceiling.
        const doubledMs = this.plainData.fromMs * 2 ** (attempt - 1);

        return Duration.ofMilliseconds(Math.min(doubledMs, this.plainData.upToMs));
    }

    public toPlainData(): BackoffPlainData
    {
        return this.plainData;
    }

    private static millisecondsOf(duration: Duration, label: string): number
    {
        // Judged by its shape, not its class, so a Duration from another
        // copy of the framework is one, and an object with only part of the
        // shape is refused here rather than failing as a TypeError below.
        if (typeof duration?.hasCalendarUnits !== "function" || typeof duration.toMilliseconds !== "function")
        {
            throw new InvalidBackoffError(`${label} must be a Duration.`);
        }

        if (duration.hasCalendarUnits())
        {
            throw new InvalidBackoffError(`${label} must have a fixed length, so not months or years.`);
        }

        const milliseconds = duration.toMilliseconds();

        if (Number.isSafeInteger(milliseconds) === false || milliseconds < 0)
        {
            throw new InvalidBackoffError(`${label} must be a non-negative, whole number of milliseconds.`);
        }

        return milliseconds;
    }

    private static storedMilliseconds(value: unknown, field: string): number
    {
        if (typeof value !== "number" || Number.isSafeInteger(value) === false || value < 0)
        {
            throw new InvalidBackoffError(`the stored ${field} is not a non-negative, whole number of milliseconds.`);
        }

        return value;
    }
}
