import { describe, expect, test } from "bun:test";

import { RestartPolicy } from "#voltis/modules/Queue/Supervisor/RestartPolicy";
import type { RestartDecision } from "#voltis/modules/Queue/Supervisor/RestartPolicy";
import type { WorkerProcessExit } from "#voltis/modules/Queue/Supervisor/WorkerSpawner";

/**
 * `RestartPolicy` decides what the supervisor does about one slot's worker
 * that exited while the supervisor was not stopping, in two phases:
 *
 * - Before the slot's first worker reports ready, every exit fails the
 *   start, so a deploy that cannot boot fails `queue:start` loudly
 *   instead of being retried in the background.
 * - After it, the slot is never abandoned. A worker that reported ready
 *   and exits 0 recycled as planned (`--max-jobs`, `--max-seconds`) and is
 *   replaced at once; anything else is a crash, restarted after a backoff
 *   doubling from 1 s to 60 s and staying there, so a worker failing
 *   through a database outage is retried once a minute, never in a tight
 *   loop. A worker that ran 30 s after its ready report resets the
 *   backoff.
 *
 * Time comes from the clock the policy is built with, so each case moves
 * a clock of its own instead of waiting. The delays are asserted as
 * literal milliseconds, not through the policy's own constants, so a
 * change to a documented delay fails here.
 */

const CLEAN_EXIT: WorkerProcessExit = { code: 0, signal: null };
const FAILED_EXIT: WorkerProcessExit = { code: 1, signal: null };
const KILLED_EXIT: WorkerProcessExit = { code: null, signal: "SIGKILL" };

/** What the supervisor's failed-spawn path hands the policy: no code and no signal. */
const SPAWN_FAILURE_EXIT: WorkerProcessExit = { code: null, signal: null };

/** A clock a case moves by hand, read by the policy whenever it needs the time. */
class ManualClock
{
    private currentMs: number = 1_000_000;

    public readonly nowMs = (): number => this.currentMs;

    public advanceBy(elapsedMs: number): void
    {
        this.currentMs += elapsedMs;
    }
}

/** A policy on a clock of its own, with its slot's first worker already past the start. */
function policyPastStart(): { readonly policy: RestartPolicy; readonly clock: ManualClock }
{
    const clock = new ManualClock();
    const policy = new RestartPolicy(clock.nowMs);

    policy.recordStarted();
    policy.recordReady();

    return { policy: policy, clock: clock };
}

/**
 * The worker in the slot crashes `elapsedMs` after it reported ready, and
 * its replacement is started and reports ready in turn. Returns the delay
 * the crash was given.
 */
function crashAfterReadyFor(policy: RestartPolicy, clock: ManualClock, elapsedMs: number): number
{
    clock.advanceBy(elapsedMs);

    const decision = policy.decideAfterExit(FAILED_EXIT);

    policy.recordStarted();
    policy.recordReady();

    return delayOf(decision);
}

/** The delay of a `restart-after` decision, failing the case for any other decision. */
function delayOf(decision: RestartDecision): number
{
    if (decision.action !== "restart-after")
    {
        throw new Error(`Expected a restart after a backoff, got '${decision.action}'.`);
    }

    return decision.delayMs;
}

describe("RestartPolicy's documented delays", () =>
{
    test("the backoff starts at 1 s and is capped at 60 s, and a run of 30 s after the ready report counts as stable", () =>
    {
        expect(RestartPolicy.FIRST_RESTART_DELAY_MS).toBe(1_000);
        expect(RestartPolicy.MAXIMUM_RESTART_DELAY_MS).toBe(60_000);
        expect(RestartPolicy.STABLE_AFTER_MS).toBe(30_000);
    });
});

describe("RestartPolicy before the slot's first worker reports ready: every exit fails the start", () =>
{
    test("an exit 0 before the first ready fails the start: a worker that exits cleanly at once is a deploy that cannot run", () =>
    {
        const policy = new RestartPolicy(new ManualClock().nowMs);

        policy.recordStarted();

        expect(policy.decideAfterExit(CLEAN_EXIT)).toEqual({ action: "fail-start" });
    });

    test("a failing exit, a signal and a spawn that never started each fail the start too", () =>
    {
        for (const exit of [FAILED_EXIT, KILLED_EXIT, SPAWN_FAILURE_EXIT])
        {
            const policy = new RestartPolicy(new ManualClock().nowMs);

            policy.recordStarted();

            expect(policy.decideAfterExit(exit)).toEqual({ action: "fail-start" });
        }
    });

    test("a slot is not past the start until its worker reports ready, however long it has been starting", () =>
    {
        const clock = new ManualClock();
        const policy = new RestartPolicy(clock.nowMs);

        expect(policy.isPastStart).toBe(false);

        policy.recordStarted();
        clock.advanceBy(10 * 60_000);

        expect(policy.isPastStart).toBe(false);
        expect(policy.decideAfterExit(FAILED_EXIT)).toEqual({ action: "fail-start" });
    });
});

describe("RestartPolicy after the first ready: a planned recycle is replaced at once, anything else is a crash", () =>
{
    test("once a worker has reported ready, the slot stays past the start, whatever its later workers do", () =>
    {
        const { policy } = policyPastStart();

        expect(policy.isPastStart).toBe(true);

        policy.decideAfterExit(FAILED_EXIT);
        policy.recordStarted();

        expect(policy.isPastStart).toBe(true);
        expect(policy.decideAfterExit(FAILED_EXIT).action).toBe("restart-after");
    });

    test("a worker that reported ready and exits 0 recycled as planned, and is replaced now, with no backoff", () =>
    {
        const { policy } = policyPastStart();

        expect(policy.decideAfterExit(CLEAN_EXIT)).toEqual({ action: "replace-now" });
    });

    test("a worker that reported ready and exits 1, or is SIGKILLed, crashed: its replacement waits the first backoff of 1 s", () =>
    {
        for (const exit of [FAILED_EXIT, KILLED_EXIT])
        {
            const { policy } = policyPastStart();

            expect(policy.decideAfterExit(exit)).toEqual({ action: "restart-after", delayMs: 1_000 });
        }
    });

    test("an exit that names a signal is a crash even when its code is 0: only a worker that ended itself recycled", () =>
    {
        const { policy } = policyPastStart();

        expect(policy.decideAfterExit({ code: 0, signal: "SIGTERM" })).toEqual({ action: "restart-after", delayMs: 1_000 });
    });

    test("a replacement that exits 0 before it reports ready is a crash, so a worker that exits at once cannot loop with no pause", () =>
    {
        const { policy } = policyPastStart();

        expect(policy.decideAfterExit(CLEAN_EXIT)).toEqual({ action: "replace-now" });

        policy.recordStarted();

        expect(policy.decideAfterExit(CLEAN_EXIT)).toEqual({ action: "restart-after", delayMs: 1_000 });
    });

    test("a new worker started in the slot is not ready until it says so, even when the worker before it was", () =>
    {
        const { policy } = policyPastStart();

        // The previous worker's ready report belongs to it alone, so the new
        // worker's exit 0 cannot pass for a planned recycle.
        policy.recordStarted();

        expect(policy.decideAfterExit(CLEAN_EXIT)).toEqual({ action: "restart-after", delayMs: 1_000 });
    });

    test("one ready report covers one exit: a second exit heard without a new ready report is a crash", () =>
    {
        const { policy } = policyPastStart();

        expect(policy.decideAfterExit(CLEAN_EXIT)).toEqual({ action: "replace-now" });
        expect(policy.decideAfterExit(CLEAN_EXIT)).toEqual({ action: "restart-after", delayMs: 1_000 });
    });

    test("a spawn that fails after the start is a crash with backoff, never a failed start", () =>
    {
        const { policy } = policyPastStart();

        policy.decideAfterExit(FAILED_EXIT);
        policy.recordStarted();

        expect(policy.decideAfterExit(SPAWN_FAILURE_EXIT)).toEqual({ action: "restart-after", delayMs: 2_000 });
    });
});

describe("RestartPolicy's backoff doubles from 1 s to 60 s and stays there", () =>
{
    test("crashes of workers that each ran under 30 s wait 1, 2, 4, 8, 16 and 32 s, then 60 s every time after", () =>
    {
        const { policy, clock } = policyPastStart();
        const delays: number[] = [];

        for (let crash = 0; crash < 10; crash += 1)
        {
            delays.push(crashAfterReadyFor(policy, clock, 5_000));
        }

        expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000, 60_000]);
    });

    test("a slot whose replacements never report ready keeps doubling to 60 s, and is never abandoned", () =>
    {
        // A database outage: every replacement fails while it boots.
        const { policy, clock } = policyPastStart();
        const delays: number[] = [];

        for (let crash = 0; crash < 8; crash += 1)
        {
            clock.advanceBy(2_000);
            delays.push(delayOf(policy.decideAfterExit(FAILED_EXIT)));
            policy.recordStarted();
        }

        expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
    });

    test("thousands of crashes later the wait is still 60 s, not an overflow to Infinity or NaN", () =>
    {
        const { policy } = policyPastStart();
        let lastDelayMs = 0;

        for (let crash = 0; crash < 5_000; crash += 1)
        {
            lastDelayMs = delayOf(policy.decideAfterExit(FAILED_EXIT));
            policy.recordStarted();
        }

        expect(lastDelayMs).toBe(60_000);
    });

    test("a planned recycle between crashes neither adds to the backoff nor resets it", () =>
    {
        const { policy, clock } = policyPastStart();

        expect(crashAfterReadyFor(policy, clock, 5_000)).toBe(1_000);

        clock.advanceBy(5_000);
        expect(policy.decideAfterExit(CLEAN_EXIT)).toEqual({ action: "replace-now" });
        policy.recordStarted();
        policy.recordReady();

        expect(crashAfterReadyFor(policy, clock, 5_000)).toBe(2_000);
    });
});

describe("RestartPolicy resets the backoff after a stable run of 30 s from the ready report", () =>
{
    test("a crash exactly 30 s after the ready report restarts after 1 s again", () =>
    {
        const { policy, clock } = policyPastStart();

        crashAfterReadyFor(policy, clock, 1_000);
        crashAfterReadyFor(policy, clock, 1_000);
        expect(crashAfterReadyFor(policy, clock, 1_000)).toBe(4_000);

        expect(crashAfterReadyFor(policy, clock, 30_000)).toBe(1_000);
    });

    test("a crash 29,999 ms after the ready report keeps doubling: the stable run is 30 s inclusive, no less", () =>
    {
        const { policy, clock } = policyPastStart();

        crashAfterReadyFor(policy, clock, 1_000);
        crashAfterReadyFor(policy, clock, 1_000);

        expect(crashAfterReadyFor(policy, clock, 29_999)).toBe(4_000);
    });

    test("after a reset the backoff doubles again from 1 s", () =>
    {
        const { policy, clock } = policyPastStart();

        crashAfterReadyFor(policy, clock, 1_000);
        crashAfterReadyFor(policy, clock, 1_000);

        expect(crashAfterReadyFor(policy, clock, 45_000)).toBe(1_000);
        expect(crashAfterReadyFor(policy, clock, 1_000)).toBe(2_000);
    });

    test("the stable run is counted from the ready report, not the start: 45 s after starting but 25 s after ready is not stable", () =>
    {
        const { policy, clock } = policyPastStart();

        crashAfterReadyFor(policy, clock, 1_000);
        clock.advanceBy(1_000);
        policy.decideAfterExit(FAILED_EXIT);

        // The replacement takes 20 s to boot, then runs 25 s.
        policy.recordStarted();
        clock.advanceBy(20_000);
        policy.recordReady();
        clock.advanceBy(25_000);

        expect(delayOf(policy.decideAfterExit(FAILED_EXIT))).toBe(4_000);
    });

    test("a replacement that never reported ready resets nothing, however long it ran before it crashed", () =>
    {
        const { policy, clock } = policyPastStart();

        crashAfterReadyFor(policy, clock, 1_000);
        clock.advanceBy(1_000);
        policy.decideAfterExit(FAILED_EXIT);
        policy.recordStarted();
        clock.advanceBy(10 * 60_000);

        expect(delayOf(policy.decideAfterExit(FAILED_EXIT))).toBe(4_000);
    });

    test("a stable worker that recycles is replaced at once, and the crash after it starts the backoff from 1 s", () =>
    {
        const { policy, clock } = policyPastStart();

        crashAfterReadyFor(policy, clock, 1_000);
        crashAfterReadyFor(policy, clock, 1_000);

        clock.advanceBy(60_000);
        expect(policy.decideAfterExit(CLEAN_EXIT)).toEqual({ action: "replace-now" });
        policy.recordStarted();
        policy.recordReady();

        expect(crashAfterReadyFor(policy, clock, 1_000)).toBe(1_000);
    });
});
