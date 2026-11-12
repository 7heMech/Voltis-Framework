import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Clock } from "@voltis/modules/DateTime/Clock";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { resetBoundClock } from "@voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { ScheduleTaskKey } from "@voltis/modules/Queue/Scheduling/Internal/ScheduleTaskKey";
import { ScheduleOccurrences } from "@voltis/modules/Queue/Scheduling/ScheduleOccurrences";
import { ScheduleRunner } from "@voltis/modules/Queue/Scheduling/ScheduleRunner";
import type { ScheduledRunClaim } from "@voltis/modules/Queue/Scheduling/Types/ScheduledRunClaim";
import type { ScheduleEntry } from "@voltis/modules/Queue/Scheduling/Types/ScheduleEntry";
import type { QueuedJobEnvelope } from "@voltis/modules/Queue/Types/QueuedJobEnvelope";
import type { QueueableWork } from "@voltis/modules/Queue/Types/QueueableWork";
import type { ScheduleBeginning, ScheduledRunPush } from "@voltis/modules/Queue/Types/ScheduledRunPush";
import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { installCapturingLogger, recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { InMemoryQueueDriver } from "@voltis/modules/Testing/Internal/Queue/InMemoryQueueDriver";
import { RecordingScheduleTimers } from "@voltis/modules/Testing/Internal/Queue/RecordingScheduleTimers";
import type { RecordedScheduleTimer } from "@voltis/modules/Testing/Internal/Queue/RecordingScheduleTimers";
import { TestJobEnvelopes } from "@voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";
import { TimerRecorder } from "@voltis/modules/Testing/Internal/Timers/TimerRecorder";

/**
 * `ScheduleRunner`, one worker's share of the schedule: at its start it
 * catches up each entry's most recent run, then arms one timer per entry
 * for the entry's next run; each fire claims the run due by now through
 * the driver and arms the next. Every worker of a connection runs one,
 * and the driver's claim lets only one of them queue each run.
 *
 * The runner waits only through the timer starter it is given, so most
 * cases hand it one that records each timer and fire it by hand, with
 * the framework clock frozen at the instant a case names: nothing waits
 * on a wall clock. The stepped timer a real worker uses is driven
 * through `TimerRecorder`. The driver is the in-memory one, which claims
 * as the database driver's upsert does: only a run later than the last
 * one queued. What eight workers racing one run on Postgres do is the
 * live tier's, in `Queue/tests/Live/ScheduleClaims.test.ts`.
 */

const WORKER_ID = "worker-a";
const DECLARED_BY = "modules/Reports/ReportsModule.ts";

/** Monday 2 November 2026, thirty seconds before 09:00 UTC (Greenwich Mean Time in London). */
const BEFORE_NINE = "2026-11-02T08:59:30.000Z";

/**
 * The in-memory driver, with what a case needs beside it: its schedule
 * verbs held until released, as a slow store holds them, and a claim
 * that throws a value that is not an `Error`.
 */
class ScriptedScheduleDriver extends InMemoryQueueDriver
{
    private heldCalls: Promise<void> | null = null;
    private releaseHeld: () => void = () => {};
    private nextClaimThrows: { readonly value: unknown } | null = null;

    /** Holds every schedule verb called from now on until {@link releaseHeldCalls}. */
    public holdCalls(): void
    {
        this.heldCalls = new Promise<void>((resolve) =>
        {
            this.releaseHeld = resolve;
        });
    }

    public releaseHeldCalls(): void
    {
        this.heldCalls = null;
        this.releaseHeld();
    }

    /** Makes the next claim throw `value` before it changes anything. */
    public throwOnNextClaim(value: unknown): void
    {
        this.nextClaimThrows = { value: value };
    }

    public override async beginSchedule(claim: ScheduledRunClaim): Promise<ScheduleBeginning>
    {
        await this.heldCalls;

        return await super.beginSchedule(claim);
    }

    public override async pushForScheduledRun(claim: ScheduledRunClaim, envelope: QueuedJobEnvelope): Promise<ScheduledRunPush>
    {
        await this.heldCalls;

        if (this.nextClaimThrows !== null)
        {
            const thrown = this.nextClaimThrows.value;

            this.nextClaimThrows = null;

            throw thrown;
        }

        return await super.pushForScheduledRun(claim, envelope);
    }
}

let logTransport: CapturingTransport;
let restoreLogger: () => void = () => {};

/** Freezes the framework clock at `iso`. */
function freezeAt(iso: string): void
{
    Clock.bind(new FrozenClock(Instant.fromIso(iso)));
}

/** An entry queueing the report job with `{ label }`, on `expression` read in `timeZone`. */
function scheduleEntry(label: string, expression: string, timeZone: string = "UTC", delayMs: number = 0): ScheduleEntry
{
    const work: QueueableWork = {
        kind: "job",
        classKey: "modules/Reports/Application/Jobs/CompileReportJob.ts#CompileReportJob",
        className: "CompileReportJob",
        encodedPayload: { label: label },
        options: {
            connection: "database",
            queue: "default",
            delayMs: delayMs,
            maxAttempts: 3,
            timeoutMs: null,
            backoff: { kind: "fixed", everyMs: 1_000 },
            onLeaseLost: LeaseLost.Retry,
            runOnce: false,
        },
    };
    const occurrences = new ScheduleOccurrences(expression, timeZone);

    return { taskKey: ScheduleTaskKey.of(work, occurrences), work: work, occurrences: occurrences, declaredBy: DECLARED_BY };
}

/** A runner of `entries` over `driver`, waiting through `timers`. */
function runnerOver(entries: readonly ScheduleEntry[], driver: InMemoryQueueDriver, timers: RecordingScheduleTimers, workerId: string = WORKER_ID): ScheduleRunner
{
    return new ScheduleRunner({ workerId: workerId, entries: entries, driver: driver, startTimer: timers.startTimer });
}

/**
 * Lets a fire the case started finish: the in-memory driver answers in
 * promise jobs alone, so every one of them has run by the next turn of
 * the event loop.
 */
async function settleFire(): Promise<void>
{
    await new Promise<void>((resolve) =>
    {
        setImmediate(resolve);
    });
}

/** Fires `timer` at `iso`, and lets the fire finish. */
async function fireAt(timer: RecordedScheduleTimer, iso: string): Promise<void>
{
    freezeAt(iso);
    timer.fire();
    await settleFire();
}

/** The labels of the jobs `driver` holds, oldest first. */
function queuedLabels(driver: InMemoryQueueDriver): readonly unknown[]
{
    return driver.jobs().map((job) => (job.envelope.payload as { readonly label: unknown }).label);
}

/** When the last run queued for `entry` was due, as ISO text, or `null`. */
function lastRunOf(driver: InMemoryQueueDriver, entry: ScheduleEntry): string | null
{
    return driver.lastRunDueAt(entry.taskKey)?.toIso({ precision: "milliseconds" }) ?? null;
}

/** The records logged on the `Queue` channel at `level`. */
async function queueRecordsAt(level: LogLevel): Promise<readonly LogRecord[]>
{
    return (await recordsCapturedOnChannel(logTransport, "Queue")).filter((record) => record.level === level);
}

/** Polls until `driver` has been asked to claim `count` runs, failing after two seconds. */
async function waitForClaims(driver: InMemoryQueueDriver, count: number): Promise<void>
{
    const deadline = performance.now() + 2_000;

    while (driver.callsOf("pushForScheduledRun") < count)
    {
        if (performance.now() > deadline)
        {
            throw new Error(`Timed out waiting for ${count} claims; the driver saw ${driver.callsOf("pushForScheduledRun")}.`);
        }

        await Bun.sleep(1);
    }
}

beforeEach(() =>
{
    const capture = installCapturingLogger();

    logTransport = capture.transport;
    restoreLogger = capture.restore;
    getGlobalLogger().setLevel(LogLevel.DEBUG);
    freezeAt(BEFORE_NINE);
});

afterEach(() =>
{
    resetBoundClock();
    restoreLogger();
});

describe("arming: one timer per entry, for the time left until its next run", () =>
{
    test("at its start the runner arms one timer per entry, each for the wait until that entry's next run", async () =>
    {
        const timers = new RecordingScheduleTimers();
        const entries = [
            scheduleEntry("minute", "* * * * *"),
            scheduleEntry("daily", "0 9 * * *", "Europe/London"),
            scheduleEntry("monthly", "0 3 1 * *"),
        ];

        await runnerOver(entries, new InMemoryQueueDriver(), timers).start();

        // 09:00 in London is 09:00 UTC in November; the monthly run is on
        // 1 December, further off than one setTimeout can wait.
        expect(timers.armed.map((timer) => timer.delayMs)).toEqual([
            30_000,
            30_000,
            Date.UTC(2026, 11, 1, 3) - Date.parse(BEFORE_NINE),
        ]);
    });

    test("a fire claims its run, then arms that entry's next run, so each fire leaves one timer for the entry", async () =>
    {
        const timers = new RecordingScheduleTimers();
        const driver = new InMemoryQueueDriver();
        const minute = scheduleEntry("minute", "* * * * *");

        await runnerOver([minute], driver, timers).start();
        await fireAt(timers.latest(), "2026-11-02T09:00:00.050Z");

        expect(queuedLabels(driver)).toEqual(["minute"]);
        expect(lastRunOf(driver, minute)).toBe("2026-11-02T09:00:00.000Z");
        expect(timers.armed.map((timer) => timer.delayMs)).toEqual([30_000, 59_950]);

        await fireAt(timers.latest(), "2026-11-02T09:01:00.000Z");
        await fireAt(timers.latest(), "2026-11-02T09:02:00.000Z");

        expect(queuedLabels(driver)).toEqual(["minute", "minute", "minute"]);
        expect(lastRunOf(driver, minute)).toBe("2026-11-02T09:02:00.000Z");
        expect(timers.armed.map((timer) => timer.delayMs)).toEqual([30_000, 59_950, 60_000, 60_000]);
    });

    test("the queued job is the entry's own work: its class key, payload and options", async () =>
    {
        const timers = new RecordingScheduleTimers();
        const driver = new InMemoryQueueDriver();
        const daily = scheduleEntry("daily", "0 9 * * *");

        await runnerOver([daily], driver, timers).start();
        await fireAt(timers.latest(), "2026-11-02T09:00:00.000Z");

        const [queued] = driver.jobs();

        expect(queued?.envelope).toMatchObject({
            kind: "job",
            job: daily.work.classKey,
            queue: "default",
            payload: { label: "daily" },
            attempts: 0,
            maxAttempts: 3,
        });
        expect(queued?.envelope.createdAt.toIso({ precision: "milliseconds" })).toBe("2026-11-02T09:00:00.000Z");
    });

    test("a start with entries says so once, naming the worker and how many entries it runs", async () =>
    {
        const entries = [scheduleEntry("minute", "* * * * *"), scheduleEntry("hourly", "0 * * * *")];

        await runnerOver(entries, new InMemoryQueueDriver(), new RecordingScheduleTimers()).start();

        const startLines = (await queueRecordsAt(LogLevel.INFO)).filter((record) => record.message === "The queue worker is running the schedule.");

        expect(startLines.map((record) => record.context)).toEqual([{ worker: WORKER_ID, entries: 2 }]);
    });

    test("a start with no entries arms nothing and says nothing", async () =>
    {
        const timers = new RecordingScheduleTimers();

        await runnerOver([], new InMemoryQueueDriver(), timers).start();

        expect(timers.armed).toEqual([]);
        expect(await recordsCapturedOnChannel(logTransport, "Queue")).toEqual([]);
    });

    test("a second start of the same runner arms and claims nothing more", async () =>
    {
        const timers = new RecordingScheduleTimers();
        const driver = new InMemoryQueueDriver();
        const runner = runnerOver([scheduleEntry("minute", "* * * * *")], driver, timers);

        await runner.start();
        await runner.start();

        expect(timers.armed).toHaveLength(1);
        expect(driver.callsOf("beginSchedule")).toBe(1);
    });
});

describe("a fire works out its run from the clock, never from the time it was armed for", () =>
{
    test("a fire three minutes late claims the most recent run due by now, once, rather than each run it missed", async () =>
    {
        const timers = new RecordingScheduleTimers();
        const driver = new InMemoryQueueDriver();
        const minute = scheduleEntry("minute", "* * * * *");

        await runnerOver([minute], driver, timers).start();
        await fireAt(timers.latest(), "2026-11-02T09:03:20.000Z");

        expect(driver.callsOf("pushForScheduledRun")).toBe(1);
        expect(queuedLabels(driver)).toEqual(["minute"]);
        expect(lastRunOf(driver, minute)).toBe("2026-11-02T09:03:00.000Z");
        // The next run is the first after now, 09:04, forty seconds off.
        expect(timers.latest().delayMs).toBe(40_000);
    });

    test("a fire that finds the clock set back before its run claims nothing, and arms the same run again for what is left", async () =>
    {
        const timers = new RecordingScheduleTimers();
        const driver = new InMemoryQueueDriver();
        const minute = scheduleEntry("minute", "* * * * *");

        await runnerOver([minute], driver, timers).start();

        const claimsBefore = driver.callsOf("pushForScheduledRun");

        await fireAt(timers.latest(), "2026-11-02T08:59:50.000Z");

        expect(driver.callsOf("pushForScheduledRun")).toBe(claimsBefore);
        expect(queuedLabels(driver)).toEqual([]);
        expect(timers.latest().delayMs).toBe(10_000);

        // The run it waited for again is claimed when it comes.
        await fireAt(timers.latest(), "2026-11-02T09:00:00.000Z");

        expect(driver.callsOf("pushForScheduledRun")).toBe(claimsBefore + 1);
        expect(lastRunOf(driver, minute)).toBe("2026-11-02T09:00:00.000Z");
    });

    test("a fire exactly at its run claims it: the run is due at, not after, its time", async () =>
    {
        const timers = new RecordingScheduleTimers();
        const driver = new InMemoryQueueDriver();

        await runnerOver([scheduleEntry("minute", "* * * * *")], driver, timers).start();
        await fireAt(timers.latest(), "2026-11-02T09:00:00.000Z");

        expect(queuedLabels(driver)).toEqual(["minute"]);
        expect(timers.latest().delayMs).toBe(60_000);
    });

    test("two workers firing one run queue one job; each says at debug whether it queued it or another worker had", async () =>
    {
        const driver = new InMemoryQueueDriver();
        const daily = scheduleEntry("daily", "0 9 * * *");
        const firstTimers = new RecordingScheduleTimers();
        const secondTimers = new RecordingScheduleTimers();

        await runnerOver([daily], driver, firstTimers, "worker-a").start();
        await runnerOver([daily], driver, secondTimers, "worker-b").start();
        await fireAt(firstTimers.latest(), "2026-11-02T09:00:00.010Z");
        await fireAt(secondTimers.latest(), "2026-11-02T09:00:00.020Z");

        expect(queuedLabels(driver)).toEqual(["daily"]);

        const fireLines = (await queueRecordsAt(LogLevel.DEBUG))
            .map((record) => [(record.context as { readonly worker: string }).worker, record.message]);

        expect(fireLines).toEqual([
            ["worker-a", "A scheduled job's run came due, and this worker queued it."],
            ["worker-b", "A scheduled job's run came due, and another worker had queued it."],
        ]);
        // Both armed the next day's run all the same.
        expect([firstTimers.latest().delayMs, secondTimers.latest().delayMs]).toEqual([86_399_990, 86_399_980]);
    });
});

describe("stopping the runner's timers", () =>
{
    test("stopAllTimers() cancels every armed timer, and a second call does nothing more", async () =>
    {
        const timers = new RecordingScheduleTimers();
        const runner = runnerOver(
            [scheduleEntry("minute", "* * * * *"), scheduleEntry("hourly", "0 * * * *"), scheduleEntry("daily", "0 9 * * *")],
            new InMemoryQueueDriver(),
            timers
        );

        await runner.start();
        runner.stopAllTimers();
        runner.stopAllTimers();

        expect(timers.armed.map((timer) => timer.isCancelled())).toEqual([true, true, true]);
    });

    test("a timer that fires after the stop claims nothing and arms nothing", async () =>
    {
        const timers = new RecordingScheduleTimers();
        const driver = new InMemoryQueueDriver();
        const runner = runnerOver([scheduleEntry("minute", "* * * * *")], driver, timers);

        await runner.start();
        runner.stopAllTimers();
        await fireAt(timers.latest(), "2026-11-02T09:00:00.000Z");

        expect(driver.callsOf("pushForScheduledRun")).toBe(0);
        expect(timers.armed).toHaveLength(1);
    });

    test("a fire already waiting on its claim when the timers stop finishes its claim, but arms no next run", async () =>
    {
        const timers = new RecordingScheduleTimers();
        const driver = new ScriptedScheduleDriver();
        const runner = runnerOver([scheduleEntry("minute", "* * * * *")], driver, timers);

        await runner.start();
        driver.holdCalls();
        freezeAt("2026-11-02T09:00:00.000Z");
        timers.latest().fire();
        await settleFire();
        runner.stopAllTimers();
        driver.releaseHeldCalls();
        await settleFire();

        expect(queuedLabels(driver)).toEqual(["minute"]);
        expect(timers.armed).toHaveLength(1);
    });

    test("a start still catching up when the timers stop arms nothing, catches up no further entry, and resolves", async () =>
    {
        const timers = new RecordingScheduleTimers();
        const driver = new ScriptedScheduleDriver();
        const runner = runnerOver([scheduleEntry("minute", "* * * * *"), scheduleEntry("hourly", "0 * * * *")], driver, timers);

        driver.holdCalls();

        const starting = runner.start();

        await settleFire();
        runner.stopAllTimers();
        driver.releaseHeldCalls();
        await starting;

        expect(timers.armed).toEqual([]);
        expect(driver.callsOf("beginSchedule")).toBe(1);
    });

    test("a runner stopped before it started never starts", async () =>
    {
        const timers = new RecordingScheduleTimers();
        const driver = new InMemoryQueueDriver();
        const runner = runnerOver([scheduleEntry("minute", "* * * * *")], driver, timers);

        runner.stopAllTimers();
        await runner.start();

        expect(timers.armed).toEqual([]);
        expect(driver.callsOf("beginSchedule")).toBe(0);
    });
});

describe("the stepped timer a worker waits with", () =>
{
    test("it never holds the process open, and cancelling it clears its timer", () =>
    {
        const recorder = TimerRecorder.install();

        try
        {
            const timer = ScheduleRunner.startSteppedTimer(60_000, () => undefined);
            const [armed] = recorder.timersArmedFor(60_000);

            expect((armed?.handle as unknown as { hasRef: () => boolean }).hasRef()).toBe(false);

            timer.cancel();
            timer.cancel();

            expect(armed?.isCleared()).toBe(true);
        }
        finally
        {
            recorder.restore();
        }
    });

    test("a run further off than one timer can wait is armed in steps no longer than the limit, and claimed only after the last", async () =>
    {
        // From Tuesday 10 November 2026, 12:00 UTC, the next New Year's Day
        // at 09:00 is 4,482,000,000ms off: two full steps, then the rest.
        const startedAtMs = Date.UTC(2026, 10, 10, 12);
        const dueAtMs = Date.UTC(2027, 0, 1, 9);
        const remainderMs = (dueAtMs - startedAtMs) - 2 * PromiseSettlement.MAX_WINDOW_MS;

        // After the claim, the next run, a year on, is armed in steps of its
        // own: fourteen full ones, then this, which is left at its length.
        const nextYearRemainderMs = (Date.UTC(2028, 0, 1, 9) - dueAtMs) - 14 * PromiseSettlement.MAX_WINDOW_MS;
        const isRunnerStep = (requestedDelayMs: number): boolean =>
            [PromiseSettlement.MAX_WINDOW_MS, remainderMs, nextYearRemainderMs].includes(requestedDelayMs);
        const recorder = TimerRecorder.install({
            shortenedDelays: new Map([[PromiseSettlement.MAX_WINDOW_MS, 1], [remainderMs, 1]]),
        });
        const driver = new InMemoryQueueDriver();
        const runner = new ScheduleRunner({
            workerId: WORKER_ID,
            entries: [scheduleEntry("new-year", "0 9 1 1 *")],
            driver: driver,
            startTimer: ScheduleRunner.startSteppedTimer,
        });

        try
        {
            freezeAt("2026-11-10T12:00:00.000Z");
            await runner.start();

            // The steps run in a millisecond each; the clock then reads the
            // run's own time, so the fire after the last step claims it.
            freezeAt("2027-01-01T09:00:00.000Z");
            await waitForClaims(driver, 1);
            runner.stopAllTimers();

            const steps = recorder.timersArmed().filter((timer) => isRunnerStep(timer.requestedDelayMs));

            expect(steps.slice(0, 3).map((timer) => timer.requestedDelayMs))
                .toEqual([PromiseSettlement.MAX_WINDOW_MS, PromiseSettlement.MAX_WINDOW_MS, remainderMs]);
            expect(steps.every((timer) => (timer.handle as unknown as { hasRef: () => boolean }).hasRef() === false)).toBe(true);
            expect(driver.callsOf("pushForScheduledRun")).toBe(1);
            expect(lastRunOf(driver, scheduleEntry("new-year", "0 9 1 1 *"))).toBe("2027-01-01T09:00:00.000Z");
            // The step pending when the timers stopped, of the next year's wait, was cleared.
            expect(steps.at(-1)?.isCleared()).toBe(true);
        }
        finally
        {
            runner.stopAllTimers();
            recorder.restore();
        }
    });
});

describe("a fire never rejects: every failure is logged, and the next run armed all the same", () =>
{
    test("a claim the store refuses is logged as a warning on the Queue channel, naming the run, and the next run still comes", async () =>
    {
        const timers = new RecordingScheduleTimers();
        const driver = new InMemoryQueueDriver();

        await runnerOver([scheduleEntry("minute", "* * * * *")], driver, timers).start();
        driver.failNext("pushForScheduledRun", new Error("the store is unreachable"));
        await fireAt(timers.latest(), "2026-11-02T09:00:00.000Z");

        const [warning] = await queueRecordsAt(LogLevel.WARN);

        expect(warning?.message).toStartWith("A scheduled job's run came due and could not be queued by this worker.");
        expect(warning?.context).toEqual({
            worker: WORKER_ID,
            job: "CompileReportJob",
            schedule: "* * * * *",
            timeZone: "UTC",
            dueAt: "2026-11-02T09:00:00Z",
            reason: "the store is unreachable",
        });
        expect(timers.latest().delayMs).toBe(60_000);

        await fireAt(timers.latest(), "2026-11-02T09:01:00.000Z");

        expect(queuedLabels(driver)).toEqual(["minute"]);
    });

    test("a thrown value that is not an Error is described in the warning, and the next run is armed", async () =>
    {
        const timers = new RecordingScheduleTimers();
        const driver = new ScriptedScheduleDriver();

        await runnerOver([scheduleEntry("minute", "* * * * *")], driver, timers).start();
        driver.throwOnNextClaim("connection reset");
        await fireAt(timers.latest(), "2026-11-02T09:00:00.000Z");

        const [warning] = await queueRecordsAt(LogLevel.WARN);

        expect((warning?.context as { readonly reason: string }).reason).toContain("connection reset");
        expect(timers.armed).toHaveLength(2);
    });

    test("a run whose job could not be stored, its delay ending past the latest storable time by then, is logged and the next run armed", async () =>
    {
        // The delay passed the boot's check, judged then; by this run it
        // would end one millisecond past the latest time the queue stores.
        const dueAtMs = Date.UTC(2026, 10, 2, 9);
        const timers = new RecordingScheduleTimers();
        const driver = new InMemoryQueueDriver();
        const delayedEntry = scheduleEntry("delayed", "0 9 * * *", "UTC", Instant.LATEST.toEpochMilliseconds() - dueAtMs + 1);

        await runnerOver([delayedEntry], driver, timers).start();
        await fireAt(timers.latest(), "2026-11-02T09:00:00.000Z");

        const [warning] = await queueRecordsAt(LogLevel.WARN);

        expect((warning?.context as { readonly reason: string }).reason)
            .toContain("would end after 13 September 275760, the latest time the queue can store");
        // Nothing reached the store, so no worker's record of the run moved.
        expect(driver.callsOf("pushForScheduledRun")).toBe(0);
        expect(timers.latest().delayMs).toBe(86_400_000);
    });

    test("an entry whose timer cannot be armed is logged at error and passed over, while every other entry is armed", async () =>
    {
        const timers = new RecordingScheduleTimers({ refusesCall: 2 });
        const entries = [scheduleEntry("minute", "* * * * *"), scheduleEntry("hourly", "0 * * * *"), scheduleEntry("daily", "0 9 * * *")];

        await runnerOver(entries, new InMemoryQueueDriver(), timers).start();

        expect(timers.armed.map((timer) => timer.delayMs)).toEqual([30_000, 30_000]);

        const errors = await queueRecordsAt(LogLevel.ERROR);

        expect(errors.map((record) => record.message)).toEqual([
            "A scheduled job's next run could not be armed, so this worker queues no further run of it until the " +
            "worker restarts. Other workers of the connection still do.",
        ]);
        expect(errors[0]?.context).toMatchObject({ schedule: "0 * * * *", reason: "No timer could be armed for 30000ms." });
    });

    test("an entry whose zone this runtime cannot read is logged as it starts and as it is armed, and the others run as usual", async () =>
    {
        const timers = new RecordingScheduleTimers();
        const driver = new InMemoryQueueDriver();
        const unreadable = scheduleEntry("unreadable", "0 9 * * *", "Mars/Olympus");

        await runnerOver([unreadable, scheduleEntry("minute", "* * * * *")], driver, timers).start();

        const [catchUpWarning] = await queueRecordsAt(LogLevel.WARN);
        const [armingError] = await queueRecordsAt(LogLevel.ERROR);

        expect(catchUpWarning?.message).toStartWith("A scheduled job's most recent run could not be checked as the worker started");
        expect(catchUpWarning?.context).toMatchObject({ timeZone: "Mars/Olympus" });
        expect(armingError?.message).toStartWith("A scheduled job's next run could not be armed");
        expect(timers.armed.map((timer) => timer.delayMs)).toEqual([30_000]);

        await fireAt(timers.latest(), "2026-11-02T09:00:00.000Z");

        expect(queuedLabels(driver)).toEqual(["minute"]);
    });

    test("an entry with no further run is armed no more, with a warning, and the others are armed", async () =>
    {
        const timers = new RecordingScheduleTimers();
        const driver = new InMemoryQueueDriver();
        const never = scheduleEntry("never", "0 0 30 2 *");

        await runnerOver([never, scheduleEntry("minute", "* * * * *")], driver, timers).start();

        const warnings = await queueRecordsAt(LogLevel.WARN);

        expect(warnings.map((record) => record.message)).toEqual(["A scheduled job has no further run, so this worker no longer arms it."]);
        expect(timers.armed.map((timer) => timer.delayMs)).toEqual([30_000]);
        expect(driver.lastRunDueAt(never.taskKey)).toBeNull();
    });
});

describe("catching up at the start: a run missed while no worker ran is queued once", () =>
{
    test("an entry seen for the first time gets its record at its most recent run and queues nothing for the past", async () =>
    {
        const driver = new InMemoryQueueDriver();
        const daily = scheduleEntry("daily", "0 9 * * *");

        await runnerOver([daily], driver, new RecordingScheduleTimers()).start();

        expect(queuedLabels(driver)).toEqual([]);
        expect(lastRunOf(driver, daily)).toBe("2026-11-01T09:00:00.000Z");

        // Another worker starting next finds the record, and its run already queued.
        await runnerOver([daily], driver, new RecordingScheduleTimers(), "worker-b").start();

        expect(queuedLabels(driver)).toEqual([]);
    });

    test("an entry whose most recent run came due while no worker ran queues that run once, and says so", async () =>
    {
        const driver = new InMemoryQueueDriver();
        const daily = scheduleEntry("daily", "0 9 * * *");

        await driver.beginSchedule(TestJobEnvelopes.scheduledRunClaim({ taskKey: daily.taskKey, jobKey: daily.work.classKey, dueAt: Instant.fromIso("2026-10-31T09:00:00.000Z") }));
        await runnerOver([daily], driver, new RecordingScheduleTimers()).start();

        expect(queuedLabels(driver)).toEqual(["daily"]);
        expect(lastRunOf(driver, daily)).toBe("2026-11-01T09:00:00.000Z");

        const catchUpLines = (await queueRecordsAt(LogLevel.INFO))
            .filter((record) => record.message.startsWith("A scheduled job's most recent run came due while no worker had queued it"));

        expect(catchUpLines.map((record) => record.context)).toEqual([{
            worker: WORKER_ID,
            job: "CompileReportJob",
            schedule: "0 9 * * *",
            timeZone: "UTC",
            dueAt: "2026-11-01T09:00:00Z",
        }]);
    });

    test("a daily entry that missed three days queues one job, for the most recent day, never a backlog", async () =>
    {
        const driver = new InMemoryQueueDriver();
        const daily = scheduleEntry("daily", "0 9 * * *");

        await driver.beginSchedule(TestJobEnvelopes.scheduledRunClaim({ taskKey: daily.taskKey, jobKey: daily.work.classKey, dueAt: Instant.fromIso("2026-11-02T09:00:00.000Z") }));
        freezeAt("2026-11-05T12:00:00.000Z");
        await runnerOver([daily], driver, new RecordingScheduleTimers()).start();

        expect(queuedLabels(driver)).toEqual(["daily"]);
        expect(lastRunOf(driver, daily)).toBe("2026-11-05T09:00:00.000Z");
    });

    test("an entry whose most recent run is already queued queues nothing, and logs nothing of a catch-up", async () =>
    {
        const driver = new InMemoryQueueDriver();
        const daily = scheduleEntry("daily", "0 9 * * *");

        await driver.beginSchedule(TestJobEnvelopes.scheduledRunClaim({ taskKey: daily.taskKey, jobKey: daily.work.classKey, dueAt: Instant.fromIso("2026-11-01T09:00:00.000Z") }));
        await runnerOver([daily], driver, new RecordingScheduleTimers()).start();

        expect(queuedLabels(driver)).toEqual([]);
        expect((await queueRecordsAt(LogLevel.INFO)).map((record) => record.message)).toEqual(["The queue worker is running the schedule."]);
    });

    test("a catch-up that cannot reach the store is logged as a warning, and the entry is armed all the same", async () =>
    {
        const timers = new RecordingScheduleTimers();
        const driver = new InMemoryQueueDriver();

        driver.failNext("beginSchedule", new Error("the store is unreachable"));
        await runnerOver([scheduleEntry("daily", "0 9 * * *")], driver, timers).start();

        const [warning] = await queueRecordsAt(LogLevel.WARN);

        expect(warning?.message).toBe(
            "A scheduled job's most recent run could not be checked as the worker started, so a run missed while no " +
            "worker was running is not queued by this worker. Its next run is armed as usual."
        );
        expect((warning?.context as { readonly reason: string }).reason).toBe("the store is unreachable");
        expect(timers.armed.map((timer) => timer.delayMs)).toEqual([30_000]);
    });
});

describe("a record dated ahead of the clock: a worker whose clock ran fast, or a hand edit", () =>
{
    const STALE_RECORD_WARNING =
        "A scheduled job's record named a run due more than 5 minutes after this worker's clock, which no worker " +
        "whose clock is right could have queued, so the record was taken as stale, and this worker queued the job's " +
        "most recent run in its place. A worker whose clock runs ahead leaves such a record, as does a hand edit of " +
        "the record. If this warning repeats, the clocks of the machines running workers differ by more than 5 " +
        "minutes, and each of those workers queues the job's runs: set their clocks right.";

    /** Gives `entry` a record naming a run due at `iso`, as a worker whose clock read that time would leave. */
    async function recordRunAt(driver: InMemoryQueueDriver, entry: ScheduleEntry, iso: string): Promise<void>
    {
        await driver.beginSchedule(TestJobEnvelopes.scheduledRunClaim({
            taskKey: entry.taskKey,
            jobKey: entry.work.classKey,
            dueAt: Instant.fromIso(iso),
        }));
    }

    test("at the start, a record a year ahead is replaced: the most recent run is queued, the record moved back to it, and a warning logged", async () =>
    {
        const driver = new InMemoryQueueDriver();
        const daily = scheduleEntry("daily", "0 9 * * *");

        await recordRunAt(driver, daily, "2027-11-01T09:00:00.000Z");
        await runnerOver([daily], driver, new RecordingScheduleTimers()).start();

        expect(queuedLabels(driver)).toEqual(["daily"]);
        expect(lastRunOf(driver, daily)).toBe("2026-11-01T09:00:00.000Z");
        expect((await queueRecordsAt(LogLevel.WARN)).map((record) => ({ message: record.message, context: record.context }))).toEqual([{
            message: STALE_RECORD_WARNING,
            context: {
                worker: WORKER_ID,
                job: "CompileReportJob",
                schedule: "0 9 * * *",
                timeZone: "UTC",
                dueAt: "2026-11-01T09:00:00Z",
            },
        }]);
        // The catch-up line is not logged as well: the warning says what happened.
        expect((await queueRecordsAt(LogLevel.INFO)).map((record) => record.message)).toEqual(["The queue worker is running the schedule."]);
    });

    test("at a fire, a record ahead of the clock is replaced, the run queued once, and later runs claimed as usual", async () =>
    {
        const timers = new RecordingScheduleTimers();
        const driver = new InMemoryQueueDriver();
        const everyMinute = scheduleEntry("minutely", "* * * * *");

        await runnerOver([everyMinute], driver, timers).start();
        // A worker whose clock ran an hour fast claimed a run due at 10:00.
        await driver.pushForScheduledRun(
            TestJobEnvelopes.scheduledRunClaim({ taskKey: everyMinute.taskKey, jobKey: everyMinute.work.classKey, dueAt: Instant.fromIso("2026-11-02T10:00:00.000Z") }),
            TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) })
        );

        await fireAt(timers.latest(), "2026-11-02T09:00:00.000Z");

        expect(lastRunOf(driver, everyMinute)).toBe("2026-11-02T09:00:00.000Z");
        expect((await queueRecordsAt(LogLevel.WARN)).map((record) => record.message)).toEqual([STALE_RECORD_WARNING]);

        await fireAt(timers.latest(), "2026-11-02T09:01:00.000Z");

        // The fast worker's own job, then this worker's two runs.
        expect(queuedLabels(driver)).toEqual(["contract", "minutely", "minutely"]);
        expect(lastRunOf(driver, everyMinute)).toBe("2026-11-02T09:01:00.000Z");
        // The run that followed was an ordinary claim: one warning in all.
        expect(await queueRecordsAt(LogLevel.WARN)).toHaveLength(1);
    });

    test("a record ahead by the margin exactly, or by less, still holds the claims: nothing is queued and nothing warned", async () =>
    {
        const daily = scheduleEntry("daily", "0 9 * * *");

        for (const recordedRun of ["2026-11-02T09:04:30.000Z", "2026-11-02T09:00:00.000Z"])
        {
            const driver = new InMemoryQueueDriver();

            // The clock reads 08:59:30, so 09:04:30 is ahead by the margin exactly.
            await recordRunAt(driver, daily, recordedRun);
            await runnerOver([daily], driver, new RecordingScheduleTimers()).start();

            expect(queuedLabels(driver)).toEqual([]);
            expect(lastRunOf(driver, daily)).toBe(recordedRun);
        }

        expect(await queueRecordsAt(LogLevel.WARN)).toEqual([]);
    });

    test("a record one millisecond past the margin is stale", async () =>
    {
        const driver = new InMemoryQueueDriver();
        const daily = scheduleEntry("daily", "0 9 * * *");

        await recordRunAt(driver, daily, "2026-11-02T09:04:30.001Z");
        await runnerOver([daily], driver, new RecordingScheduleTimers()).start();

        expect(queuedLabels(driver)).toEqual(["daily"]);
        expect(lastRunOf(driver, daily)).toBe("2026-11-01T09:00:00.000Z");
        expect(ScheduleRunner.STALE_RECORD_MARGIN_MS).toBe(300_000);
    });
});
