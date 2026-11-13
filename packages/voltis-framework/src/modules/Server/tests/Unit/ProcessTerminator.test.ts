import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";

import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { ProcessTerminator } from "@voltis/modules/Server/Instance/ProcessTerminator";
import type { TerminationOutcome } from "@voltis/modules/Server/Instance/ProcessTerminator";
import { ScriptedProcessSignaller } from "@voltis/modules/Testing/Internal/Process/ScriptedProcessSignaller";

/**
 * `ProcessTerminator` stops one process by its pid for `server:stop`,
 * `queue:stop` and the queue's launcher: SIGTERM, a wait bounded by the
 * caller's budget, then SIGKILL only when the caller says the pid is
 * proven to be the process it was recorded for. Each `TerminationOutcome`
 * tells the caller something different it must act on, so each is pinned
 * here with the path that produced it.
 *
 * No real process is signalled: a `ScriptedProcessSignaller` answers for
 * the pid. The waits run on Bun's fake timers, which fake `Bun.sleep()`
 * and `performance.now()` alike, so every wait, the two-second SIGKILL
 * grace included, is measured exactly and costs no wall-clock time.
 */

const PID = 424_242;

/** How many fake timers to fire before a case is taken to have hung. */
const MAXIMUM_TIMER_STEPS = 1_000;

/**
 * Drives fake time until `pending` settles: each step lets the async
 * work run up to its next sleep, then fires the next timer. Fails loud
 * when the work neither settles nor arms another timer, so a wait that
 * never ends fails the case rather than hanging the file.
 */
async function settleOnFakeTime<ResultType>(pending: Promise<ResultType>): Promise<ResultType>
{
    let hasSettled = false;

    pending.then(
        () =>
        {
            hasSettled = true;
        },
        () =>
        {
            hasSettled = true;
        }
    );

    for (let timerStep = 0; timerStep < MAXIMUM_TIMER_STEPS; timerStep += 1)
    {
        await letMicrotasksRun();

        if (hasSettled)
        {
            return await pending;
        }

        jest.advanceTimersToNextTimer();
    }

    throw new Error(`The work did not settle within ${MAXIMUM_TIMER_STEPS} fake timer steps.`);
}

async function letMicrotasksRun(): Promise<void>
{
    for (let turn = 0; turn < 10; turn += 1)
    {
        await Promise.resolve();
    }
}

/**
 * A process that exits on its own at the very moment SIGKILL is sent, so
 * the kill finds no such process: the race between a graceful wait running
 * out and a slow but willing exit.
 */
class ExitsAsSignalledForKill extends ScriptedProcessSignaller
{
    public override kill(pid: number): boolean
    {
        this.markDead(pid);

        return super.kill(pid);
    }
}

/** Terminates `PID` on fake time, and reports how much fake time passed. */
async function terminateOnFakeTime(
    signaller: ScriptedProcessSignaller,
    options: { readonly gracefulWaitMs: number; readonly mayForceKill: boolean }
): Promise<{ readonly outcome: TerminationOutcome; readonly fakeElapsedMs: number }>
{
    const startedAtMs = performance.now();
    const outcome = await settleOnFakeTime(new ProcessTerminator(signaller).terminate(PID, options));

    return { outcome: outcome, fakeElapsedMs: performance.now() - startedAtMs };
}

/** A value whose every property read throws, as a revoked proxy's does. */
function unreadableThrownValue(): Error
{
    const { proxy, revoke } = Proxy.revocable({}, {});

    revoke();

    return proxy as unknown as Error;
}

beforeEach(() =>
{
    jest.useFakeTimers();
});

afterEach(() =>
{
    jest.useRealTimers();
});

describe("ProcessTerminator.terminate — when SIGTERM itself answers", () =>
{
    test("a SIGTERM that finds no such process (ESRCH) reports already-gone at once, with no liveness poll and no SIGKILL", async () =>
    {
        const signaller = new ScriptedProcessSignaller().script(PID, { liveness: "always-alive", terminateResult: "already-gone" });

        const { outcome, fakeElapsedMs } = await terminateOnFakeTime(signaller, { gracefulWaitMs: 1_000, mayForceKill: true });

        expect(outcome).toEqual({ outcome: "already-gone" });
        expect(fakeElapsedMs).toBe(0);
        expect(signaller.terminatedPids).toEqual([PID]);
        expect(signaller.alivenessCheckedPids).toEqual([]);
        expect(signaller.killedPids).toEqual([]);
    });

    test("a pid that names no process at all reports already-gone too, since a stopped process is the goal either way", async () =>
    {
        const signaller = new ScriptedProcessSignaller();

        const { outcome } = await terminateOnFakeTime(signaller, { gracefulWaitMs: 1_000, mayForceKill: true });

        expect(outcome).toEqual({ outcome: "already-gone" });
        expect(signaller.killedPids).toEqual([]);
    });

    test("a SIGTERM that throws reports unsignallable with that error's message, and sends nothing more even when SIGKILL is allowed", async () =>
    {
        const signaller = new ScriptedProcessSignaller().script(PID, {
            liveness: "always-alive",
            terminateThrows: new Error("EPERM: not permitted to send SIGTERM"),
        });

        const { outcome, fakeElapsedMs } = await terminateOnFakeTime(signaller, { gracefulWaitMs: 1_000, mayForceKill: true });

        expect(outcome).toEqual({ outcome: "unsignallable", reason: "EPERM: not permitted to send SIGTERM" });
        expect(fakeElapsedMs).toBe(0);
        expect(signaller.alivenessCheckedPids).toEqual([]);
        expect(signaller.killedPids).toEqual([]);
    });

    test("a thrown value that cannot even be read is still reported as unsignallable, so terminate() never rejects", async () =>
    {
        const signaller = new ScriptedProcessSignaller().script(PID, {
            liveness: "always-alive",
            terminateThrows: unreadableThrownValue(),
        });

        const { outcome } = await terminateOnFakeTime(signaller, { gracefulWaitMs: 1_000, mayForceKill: true });

        expect(outcome).toEqual({ outcome: "unsignallable", reason: ThrownValueDescriber.UNDESCRIBABLE_VALUE });
    });
});

describe("ProcessTerminator.terminate — the graceful wait", () =>
{
    test("a process that exits on SIGTERM is seen gone at the first poll: exited, not forced, after no wait, and SIGKILL is never sent", async () =>
    {
        const signaller = new ScriptedProcessSignaller().script(PID, { liveness: "dies-on-terminate" });

        const { outcome } = await terminateOnFakeTime(signaller, { gracefulWaitMs: 1_000, mayForceKill: true });

        expect(outcome).toEqual({ outcome: "exited", forced: false, waitedMs: 0 });
        expect(signaller.alivenessCheckedPids).toEqual([PID]);
        expect(signaller.killedPids).toEqual([]);
    });

    test("a process that exits on its own partway through the wait is reported exited, not forced, within one poll of its exit, and the rest of the budget is not spent", async () =>
    {
        const signaller = new ScriptedProcessSignaller().script(PID, { liveness: "always-alive" });

        setTimeout(() =>
        {
            signaller.markDead(PID);
        }, 200);

        const { outcome, fakeElapsedMs } = await terminateOnFakeTime(signaller, { gracefulWaitMs: 5_000, mayForceKill: true });

        expect(outcome.outcome).toBe("exited");

        if (outcome.outcome !== "exited")
        {
            throw new Error("unreachable");
        }

        expect(outcome.forced).toBe(false);
        expect(outcome.waitedMs).toBeGreaterThanOrEqual(200);
        expect(outcome.waitedMs).toBeLessThan(400);
        expect(fakeElapsedMs).toBe(outcome.waitedMs);
        expect(signaller.killedPids).toEqual([]);

        // Liveness is judged against the pid alone, at every poll.
        expect(signaller.alivenessCheckedPids.length).toBeGreaterThan(1);
        expect(signaller.alivenessCheckedPids.every((checkedPid) => checkedPid === PID)).toBe(true);
    });
});

describe("ProcessTerminator.terminate — SIGKILL only when the caller allows it", () =>
{
    test("an expired wait with SIGKILL not allowed reports kill-withheld after exactly the budget, and the process a SIGKILL would have stopped is left running", async () =>
    {
        // The process would die on SIGKILL, so a terminator that ignored
        // `mayForceKill` would report it exited and forced instead.
        const signaller = new ScriptedProcessSignaller().script(PID, { liveness: "dies-on-kill" });

        const { outcome, fakeElapsedMs } = await terminateOnFakeTime(signaller, { gracefulWaitMs: 300, mayForceKill: false });

        expect(outcome).toEqual({ outcome: "kill-withheld", waitedMs: 300 });
        expect(fakeElapsedMs).toBe(300);
        expect(signaller.terminatedPids).toEqual([PID]);
        expect(signaller.killedPids).toEqual([]);
        expect(signaller.isAlive(PID)).toBe(true);
    });

    test("an expired wait with SIGKILL allowed sends it once, and a process it stops reports exited and forced, its wait counting the whole graceful budget", async () =>
    {
        const signaller = new ScriptedProcessSignaller().script(PID, { liveness: "dies-on-kill" });

        const { outcome } = await terminateOnFakeTime(signaller, { gracefulWaitMs: 300, mayForceKill: true });

        // 300 ms of graceful wait, then the SIGKILLed process is seen
        // gone at the forced wait's first poll.
        expect(outcome).toEqual({ outcome: "exited", forced: true, waitedMs: 300 });
        expect(signaller.terminatedPids).toEqual([PID]);
        expect(signaller.killedPids).toEqual([PID]);
    });

    test("a process that outlives SIGKILL reports survived-kill after the graceful budget plus the forced-kill wait, and nothing is sent a third time", async () =>
    {
        const signaller = new ScriptedProcessSignaller().script(PID, { liveness: "always-alive" });

        const { outcome, fakeElapsedMs } = await terminateOnFakeTime(signaller, { gracefulWaitMs: 300, mayForceKill: true });

        expect(outcome).toEqual({ outcome: "survived-kill", waitedMs: 300 + ProcessTerminator.FORCED_KILL_WAIT_MS });
        expect(fakeElapsedMs).toBe(300 + ProcessTerminator.FORCED_KILL_WAIT_MS);
        expect(signaller.terminatedPids).toEqual([PID]);
        expect(signaller.killedPids).toEqual([PID]);
    });

    test("a SIGKILL that throws reports unsignallable with the SIGKILL's own message, not the SIGTERM's, and no forced wait follows it", async () =>
    {
        const signaller = new ScriptedProcessSignaller().script(PID, {
            liveness: "always-alive",
            killThrows: new Error("EPERM: not permitted to send SIGKILL"),
        });

        const { outcome, fakeElapsedMs } = await terminateOnFakeTime(signaller, { gracefulWaitMs: 300, mayForceKill: true });

        expect(outcome).toEqual({ outcome: "unsignallable", reason: "EPERM: not permitted to send SIGKILL" });
        expect(fakeElapsedMs).toBe(300);
        expect(signaller.terminatedPids).toEqual([PID]);
        expect(signaller.killedPids).toEqual([PID]);
    });

    test("regression: a process that exits on its own just as the graceful wait runs out is reported exited and not forced, since SIGKILL found no such process", async () =>
    {
        // The SIGKILL's answer was ignored, so a process that had exited
        // on its own was reported as force-stopped.
        const signaller = new ExitsAsSignalledForKill().script(PID, { liveness: "always-alive" });

        const { outcome } = await terminateOnFakeTime(signaller, { gracefulWaitMs: 300, mayForceKill: true });

        expect(outcome).toEqual({ outcome: "exited", forced: false, waitedMs: 300 });
        expect(signaller.killedPids).toEqual([PID]);
    });

    test("a zero graceful budget sends SIGKILL straight after SIGTERM's single poll, when it is allowed", async () =>
    {
        const signaller = new ScriptedProcessSignaller().script(PID, { liveness: "dies-on-kill" });

        const { outcome } = await terminateOnFakeTime(signaller, { gracefulWaitMs: 0, mayForceKill: true });

        expect(outcome).toEqual({ outcome: "exited", forced: true, waitedMs: 0 });
        expect(signaller.killedPids).toEqual([PID]);
    });
});

describe("ProcessTerminator.waitUntilGone — a bounded poll of one pid", () =>
{
    test("a pid already gone answers at once after one liveness check, with no sleep", async () =>
    {
        const signaller = new ScriptedProcessSignaller();
        const startedAtMs = performance.now();

        const wait = await settleOnFakeTime(new ProcessTerminator(signaller).waitUntilGone(PID, 1_000));

        expect(wait).toEqual({ isGone: true, elapsedMs: 0 });
        expect(signaller.alivenessCheckedPids).toEqual([PID]);
        expect(performance.now() - startedAtMs).toBe(0);
    });

    test("a budget that is not a whole number of poll intervals ends exactly on the budget: the last sleep is shortened, never overshooting by a poll", async () =>
    {
        const signaller = new ScriptedProcessSignaller().script(PID, { liveness: "always-alive" });

        const wait = await settleOnFakeTime(new ProcessTerminator(signaller).waitUntilGone(PID, 160));

        expect(wait).toEqual({ isGone: false, elapsedMs: 160 });
    });

    test("a process that dies between the last full poll and the budget's end is still seen gone, since liveness is checked before the budget is", async () =>
    {
        const signaller = new ScriptedProcessSignaller().script(PID, { liveness: "always-alive" });

        setTimeout(() =>
        {
            signaller.markDead(PID);
        }, 155);

        const wait = await settleOnFakeTime(new ProcessTerminator(signaller).waitUntilGone(PID, 160));

        expect(wait).toEqual({ isGone: true, elapsedMs: 160 });
    });

    test("a zero budget checks once and answers not gone without sleeping", async () =>
    {
        const signaller = new ScriptedProcessSignaller().script(PID, { liveness: "always-alive" });

        const wait = await settleOnFakeTime(new ProcessTerminator(signaller).waitUntilGone(PID, 0));

        expect(wait).toEqual({ isGone: false, elapsedMs: 0 });
        expect(signaller.alivenessCheckedPids).toEqual([PID]);
    });

    test("a negative budget is treated as already spent: one check, no sleep", async () =>
    {
        const signaller = new ScriptedProcessSignaller().script(PID, { liveness: "always-alive" });

        const wait = await settleOnFakeTime(new ProcessTerminator(signaller).waitUntilGone(PID, -50));

        expect(wait).toEqual({ isGone: false, elapsedMs: 0 });
        expect(signaller.alivenessCheckedPids).toEqual([PID]);
    });
});
