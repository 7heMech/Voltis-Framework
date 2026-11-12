import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { ChannelLogger } from "@voltis/modules/Logging/ChannelLogger";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { WorkableQueueDriver } from "@voltis/modules/Queue/Drivers/QueueDriver";
import { JobEnvelopeFactory } from "@voltis/modules/Queue/Internal/JobEnvelopeFactory";
import type { ScheduledRunClaim } from "@voltis/modules/Queue/Scheduling/Types/ScheduledRunClaim";
import type { ScheduleEntry } from "@voltis/modules/Queue/Scheduling/Types/ScheduleEntry";
import type { ScheduleTimer, ScheduleTimerStarter } from "@voltis/modules/Queue/Scheduling/Types/ScheduleTimer";
import { DeadlineTimer } from "@voltis/modules/Queue/Worker/DeadlineTimer";

export type ScheduleRunnerDependencies = {
    readonly workerId: string;

    /** The entries on this worker's queue connection. */
    readonly entries: readonly ScheduleEntry[];

    readonly driver: WorkableQueueDriver;

    /**
     * Arms each wait. A worker passes {@link ScheduleRunner.startSteppedTimer};
     * a test passes one it drives itself.
     */
    readonly startTimer: ScheduleTimerStarter;
};

/**
 * Queues one worker's share of the schedule. For each entry it arms one
 * timer for the entry's next run, and when that fires it claims the run,
 * then arms the next. Every worker of a connection does the same, and the
 * claim is what lets only one of them queue each run, so nothing here
 * depends on how many workers there are.
 *
 * The timers are the framework's own. A wait longer than one timer can
 * arm is armed in steps, no timer holds the process open, and
 * `stopAllTimers()` cancels every one.
 *
 * A fire never trusts the time it was armed for. A worker whose thread
 * was blocked, or whose machine slept, fires late, so the run it claims is
 * the most recent one due by now, worked out afresh. A fire that finds the
 * clock earlier than the run it was armed for, because the system clock
 * was set back, claims nothing and waits again.
 *
 * At its start a worker claims each entry's most recent run, so one that
 * came due while no worker was running is queued once: that run only,
 * never a backlog. An entry seen for the first time is given its record
 * instead, with that run marked as queued, so it never runs for the past.
 *
 * A record naming a run due more than {@link STALE_RECORD_MARGIN_MS} after
 * this worker's clock is stale: no worker whose clock is right could have
 * queued that run, and every claim would lose to it until the clock caught
 * up. A claim replaces such a record, and the runner logs a warning, since
 * the cause is a clock running ahead or a hand edit of the record.
 *
 * Nothing awaits a timer, so a fire catches every failure and logs it:
 * the entry's next run is armed all the same.
 */
export class ScheduleRunner
{
    public static readonly displayName: string = "ScheduleRunner";

    /**
     * How far after this worker's clock a recorded run may be due before
     * the record is taken as stale. It is well above how far apart the
     * clocks of healthy machines drift, because two workers whose clocks
     * differ by more than this each replace the other's record and each
     * queue the entry's runs, while a margin of zero would let a worker
     * whose fire came late replace a record its slightly faster neighbour
     * had just written, and queue a run twice. A record dated ahead by less
     * than this still holds the entry's claims until the clock reaches it.
     */
    public static readonly STALE_RECORD_MARGIN_MS: number = 5 * 60_000;

    /** The timer armed for each entry, by its task key, while the runner runs. */
    private readonly armedTimers = new Map<string, ScheduleTimer>();

    private state: "not-started" | "running" | "stopped" = "not-started";

    public constructor(private readonly dependencies: ScheduleRunnerDependencies) {}

    /**
     * Catches up each entry's most recent run, then arms its next. Never
     * rejects: an entry whose catch-up fails is logged, and still armed.
     */
    public async start(): Promise<void>
    {
        if (this.state !== "not-started")
        {
            return;
        }

        this.state = "running";

        for (const entry of this.dependencies.entries)
        {
            if (this.state !== "running")
            {
                return;
            }

            await this.catchUpMostRecentRun(entry);
            this.armNextRun(entry, Clock.now());
        }

        if (this.dependencies.entries.length > 0)
        {
            this.channel().info("The queue worker is running the schedule.", {
                worker: this.dependencies.workerId,
                entries: this.dependencies.entries.length,
            });
        }
    }

    /**
     * Cancels every armed timer and arms no more, so this worker claims no
     * further run: a fire already under way finishes its claim but arms no
     * next run, and a start still catching up arms nothing. Idempotent.
     */
    public stopAllTimers(): void
    {
        this.state = "stopped";

        for (const armedTimer of this.armedTimers.values())
        {
            armedTimer.cancel();
        }

        this.armedTimers.clear();
    }

    /**
     * The timer a worker's runner waits with: armed in steps, so a run a
     * month or a year off never overflows one timer, and never holding the
     * process open.
     */
    public static startSteppedTimer(delayMs: number, onDue: () => void): ScheduleTimer
    {
        const timer = DeadlineTimer.start(delayMs, onDue).allowProcessToEnd();

        return { cancel: () => timer.cancel() };
    }

    private channel(): ChannelLogger
    {
        return log().channel("Queue");
    }

    private async catchUpMostRecentRun(entry: ScheduleEntry): Promise<void>
    {
        try
        {
            const mostRecentRun = entry.occurrences.latestAtOrBefore(Clock.now());

            if (mostRecentRun === null)
            {
                return;
            }

            const claim = ScheduleRunner.claimOf(entry, mostRecentRun);

            if (await this.dependencies.driver.beginSchedule(claim) === "begun")
            {
                return;
            }

            const outcome = await this.dependencies.driver.pushForScheduledRun(claim, JobEnvelopeFactory.envelopeFor(entry.work));

            if (outcome === "queued")
            {
                this.channel().info(
                    "A scheduled job's most recent run came due while no worker had queued it, so it is queued now.",
                    { ...this.logContextOf(entry), dueAt: ScheduleRunner.formatDueTime(mostRecentRun) }
                );
            }
            else if (outcome === "queued-over-later-record")
            {
                this.reportStaleRecordReplaced(entry, mostRecentRun);
            }
        }
        catch (catchUpFailure)
        {
            this.channel().warn(
                "A scheduled job's most recent run could not be checked as the worker started, so a run missed " +
                "while no worker was running is not queued by this worker. Its next run is armed as usual.",
                { ...this.logContextOf(entry), reason: ScheduleRunner.describeFailure(catchUpFailure) }
            );
        }
    }

    /** Arms the entry's first run after `after`. */
    private armNextRun(entry: ScheduleEntry, after: Instant): void
    {
        this.armLoggingFailure(entry, () =>
        {
            const nextRun = entry.occurrences.nextAfter(after);

            if (nextRun === null)
            {
                this.armedTimers.delete(entry.taskKey);
                this.channel().warn("A scheduled job has no further run, so this worker no longer arms it.", this.logContextOf(entry));

                return;
            }

            this.armFor(entry, nextRun);
        });
    }

    /**
     * Runs `arm` while the runner runs, and never throws: arming happens
     * inside a timer, where nothing would hear a failure, so an entry that
     * cannot be armed is logged, and waits for the worker's next start.
     */
    private armLoggingFailure(entry: ScheduleEntry, arm: () => void): void
    {
        if (this.state !== "running")
        {
            return;
        }

        try
        {
            arm();
        }
        catch (armingFailure)
        {
            this.armedTimers.delete(entry.taskKey);
            this.channel().error(
                "A scheduled job's next run could not be armed, so this worker queues no further run of it until " +
                "the worker restarts. Other workers of the connection still do.",
                { ...this.logContextOf(entry), reason: ScheduleRunner.describeFailure(armingFailure) }
            );
        }
    }

    private armFor(entry: ScheduleEntry, run: Instant): void
    {
        const delayMs = Math.max(0, run.toEpochMilliseconds() - Clock.now().toEpochMilliseconds());

        this.armedTimers.set(entry.taskKey, this.dependencies.startTimer(delayMs, () => void this.fire(entry, run)));
    }

    /**
     * Runs when an entry's timer expires: it claims the entry's run and
     * queues its job, then arms the entry's next run.
     *
     * The run it claims is worked out again from the clock, not taken from
     * the timer. A worker whose thread was blocked, or whose machine slept,
     * fires late, possibly after a later run has come due, so it claims the
     * most recent run due by now: one run, never each one it missed. The
     * driver claims the run and queues its job as one step, so the first
     * worker to claim a run queues its job, and every other worker's claim
     * of that run queues nothing. When the clock reads earlier than the run the
     * timer was armed for, because the system clock was set back, nothing
     * is claimed, and the same run is armed again for the time left.
     *
     * A timer calls this and nothing awaits it, so it never rejects: a
     * claim that fails is logged as a warning, and the next run is armed
     * all the same. Once the runner's timers are stopped, a fire that
     * starts does nothing, and one already waiting on its claim arms no
     * next run.
     */
    private async fire(entry: ScheduleEntry, armedFor: Instant): Promise<void>
    {
        if (this.state !== "running")
        {
            return;
        }

        const now = Clock.now();

        if (now.isBefore(armedFor))
        {
            // The same run, armed again for what is left of the wait.
            this.armLoggingFailure(entry, () => this.armFor(entry, armedFor));

            return;
        }

        // Worked out afresh rather than taken from the timer: a late fire
        // may be past a later run than the one it was armed for.
        let claimedRun = armedFor;

        try
        {
            claimedRun = entry.occurrences.latestAtOrBefore(now) ?? armedFor;

            const outcome = await this.dependencies.driver.pushForScheduledRun(
                ScheduleRunner.claimOf(entry, claimedRun),
                JobEnvelopeFactory.envelopeFor(entry.work)
            );

            if (outcome === "queued-over-later-record")
            {
                this.reportStaleRecordReplaced(entry, claimedRun);
            }
            else
            {
                this.channel().debug(
                    outcome === "queued"
                        ? "A scheduled job's run came due, and this worker queued it."
                        : "A scheduled job's run came due, and another worker had queued it.",
                    { ...this.logContextOf(entry), dueAt: ScheduleRunner.formatDueTime(claimedRun) }
                );
            }
        }
        catch (fireFailure)
        {
            this.channel().warn(
                "A scheduled job's run came due and could not be queued by this worker. Another worker may have " +
                "queued it. If none did, it is queued when a worker next starts, unless a later run of the job " +
                "has come due by then. The job's next run is armed as usual.",
                {
                    ...this.logContextOf(entry),
                    dueAt: ScheduleRunner.formatDueTime(claimedRun),
                    reason: ScheduleRunner.describeFailure(fireFailure),
                }
            );
        }

        this.armNextRun(entry, now);
    }

    /**
     * The claim replaced a record naming a run due more than the margin
     * after this worker's clock, and queued the run due at `queuedRun`.
     */
    private reportStaleRecordReplaced(entry: ScheduleEntry, queuedRun: Instant): void
    {
        const marginMinutes = ScheduleRunner.STALE_RECORD_MARGIN_MS / 60_000;

        this.channel().warn(
            `A scheduled job's record named a run due more than ${marginMinutes} minutes after this worker's clock, ` +
            "which no worker whose clock is right could have queued, so the record was taken as stale, and this " +
            "worker queued the job's most recent run in its place. A worker whose clock runs ahead leaves such a " +
            "record, as does a hand edit of the record. If this warning repeats, the clocks of the machines running " +
            `workers differ by more than ${marginMinutes} minutes, and each of those workers queues the job's runs: ` +
            "set their clocks right.",
            { ...this.logContextOf(entry), dueAt: ScheduleRunner.formatDueTime(queuedRun) }
        );
    }

    private static claimOf(entry: ScheduleEntry, dueAt: Instant): ScheduledRunClaim
    {
        return {
            taskKey: entry.taskKey,
            jobKey: entry.work.classKey,
            dueAt: dueAt,
            staleRecordAfter: Clock.now().plus(Duration.ofMilliseconds(ScheduleRunner.STALE_RECORD_MARGIN_MS)),
        };
    }

    private logContextOf(entry: ScheduleEntry): Record<string, unknown>
    {
        return {
            worker: this.dependencies.workerId,
            job: entry.work.className,
            schedule: entry.occurrences.expression,
            timeZone: entry.occurrences.timeZone,
        };
    }

    /**
     * When a run was due, as ISO 8601 text for a log line. Seconds are
     * enough, since a run is always due on a whole minute.
     */
    private static formatDueTime(dueAt: Instant): string
    {
        return dueAt.toIso({ precision: "seconds" });
    }

    private static describeFailure(failure: unknown): string
    {
        return ThrownValueDescriber.messageOf(failure);
    }
}
