import { afterEach, describe, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import { ProcessSignaller } from "#voltis/modules/Server/Instance/ProcessSignaller";

/**
 * `ProcessSignaller` is the one home for OS liveness checks and signalling:
 * `isAlive` probes existence with signal `0` (EPERM counts as alive — the
 * process exists, we just may not signal it), while `terminate` / `kill`
 * report delivered (`true`) versus already-gone (`false`, ESRCH) and rethrow
 * every other refusal.
 *
 * These tests signal only processes they spawn themselves — short-lived
 * `bun -e` children — plus pid-1 probes that run only when the kernel is
 * proven to refuse this process's signals (the permission gate below).
 * Every child is tracked and reaped in `afterEach` with a bounded wait,
 * so no subprocess outlives its test and no wait can hang the file.
 */

const CHILD_EXIT_WAIT_MS = 5000;

/**
 * True when this process could genuinely deliver a signal to pid 1 —
 * running as root, or (in a container started with `--user`) as a
 * non-root uid that happens to own pid 1. The probe sends signal `0`,
 * which delivers nothing. Both pid-1 tests skip when it holds: their
 * EPERM branches would be unreachable, and the SIGTERM case would
 * genuinely terminate the system's init. A probe failure other than
 * EPERM also skips — only a proven kernel refusal makes the EPERM
 * pins meaningful. A uid check cannot stand in for this: non-root and
 * unable-to-signal-init are different facts, and only the second is
 * the one that keeps these tests safe everywhere.
 */
const canSignalPidOne = (() =>
{
    try
    {
        process.kill(1, 0);

        return true;
    }
    catch (probeError)
    {
        return (probeError as NodeJS.ErrnoException).code !== "EPERM";
    }
})();

const signaller = new ProcessSignaller();

const spawnedChildren: Subprocess[] = [];

/**
 * Wait for a child to exit, bounded. A child that overstays is SIGKILLed,
 * observed to the end, and the test fails loud naming its pid — the wait
 * can never hang the file and never leaks a survivor.
 */
async function awaitExitWithin(child: Subprocess, waitDescription: string): Promise<void>
{
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    const deadline = new Promise<"timed-out">((resolve) =>
    {
        timeoutHandle = setTimeout(() => resolve("timed-out"), CHILD_EXIT_WAIT_MS);
    });

    const outcome = await Promise.race([
        child.exited.then(() => "exited" as const),
        deadline,
    ]);

    clearTimeout(timeoutHandle);

    if (outcome === "timed-out")
    {
        child.kill("SIGKILL");
        await child.exited;

        throw new Error(
            `${waitDescription}: child process ${child.pid} did not exit within ${CHILD_EXIT_WAIT_MS}ms and was SIGKILLed by the test.`
        );
    }
}

/** A child that runs until signalled — the live target for delivery tests. */
function spawnIdlingChild(): Subprocess
{
    const child = Bun.spawn(["bun", "-e", "setInterval(() => {}, 1000);"]);

    spawnedChildren.push(child);

    return child;
}

/**
 * Spawn an empty-script child and wait until Bun has reaped it, returning a
 * pid that verifiably no longer names a process. (Pid reuse inside the
 * microseconds between reap and assertion is not a realistic hazard —
 * both macOS and Linux allocate pids sequentially.)
 */
async function spawnAndReapChild(): Promise<number>
{
    const child = Bun.spawn(["bun", "-e", ""]);

    spawnedChildren.push(child);
    await awaitExitWithin(child, "Waiting for the empty-script child");

    return child.pid;
}

/**
 * Read the child's stdout until it prints "ready", bounded. The handshake
 * removes the spawn race: once "ready" has been observed, the child's no-op
 * SIGTERM handler is guaranteed installed, so a later SIGTERM cannot end it
 * via the default disposition.
 */
async function waitForReadyHandshake(child: Subprocess<"ignore", "pipe", "inherit">): Promise<void>
{
    const readUntilReady = async (): Promise<"ready" | "stdout-closed"> =>
    {
        const reader = child.stdout.getReader();
        const decoder = new TextDecoder();
        let received = "";

        try
        {
            while (received.includes("ready") === false)
            {
                const chunk = await reader.read();

                if (chunk.done === true)
                {
                    return "stdout-closed";
                }

                received += decoder.decode(chunk.value, { stream: true });
            }

            return "ready";
        }
        finally
        {
            reader.releaseLock();
        }
    };

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    const deadline = new Promise<"timed-out">((resolve) =>
    {
        timeoutHandle = setTimeout(() => resolve("timed-out"), CHILD_EXIT_WAIT_MS);
    });

    const outcome = await Promise.race([readUntilReady(), deadline]);

    clearTimeout(timeoutHandle);

    if (outcome !== "ready")
    {
        throw new Error(
            `Child process ${child.pid} never signalled readiness (${outcome}) — its SIGTERM handler cannot be assumed installed.`
        );
    }
}

/** A live child whose readiness handshake proves it now ignores SIGTERM. */
async function spawnSigtermIgnoringChild(): Promise<Subprocess<"ignore", "pipe", "inherit">>
{
    const child = Bun.spawn(
        ["bun", "-e", 'process.on("SIGTERM", () => {}); console.log("ready"); setInterval(() => {}, 1000);'],
        { stdout: "pipe" }
    );

    spawnedChildren.push(child);
    await waitForReadyHandshake(child);

    return child;
}

afterEach(async () =>
{
    for (const child of spawnedChildren.splice(0))
    {
        if (child.exitCode === null && child.signalCode === null)
        {
            child.kill("SIGKILL");
        }

        await awaitExitWithin(child, "Test teardown");
    }
});

describe("ProcessSignaller.isAlive — existence probes via signal 0", () =>
{
    test("reports the current test process as alive", () =>
    {
        expect(signaller.isAlive(process.pid)).toBe(true);
    });

    test("reports a spawned child as no longer alive once it has exited and been reaped — ESRCH is absence", async () =>
    {
        const exitedPid = await spawnAndReapChild();

        expect(signaller.isAlive(exitedPid)).toBe(false);
    });

    // Skipped whenever this process could actually signal pid 1 (root, or
    // a same-uid container init): the check would then pass via the
    // plain-delivery path instead of the EPERM branch this test exists to
    // pin — a pass must always mean EPERM was translated to "alive".
    test.skipIf(canSignalPidOne)(
        "treats pid 1 as alive — EPERM from a process we may not signal still proves a process exists",
        () =>
        {
            expect(signaller.isAlive(1)).toBe(true);
        }
    );

    test("a pid far beyond the OS pid space reads as not alive — the kernel answers ESRCH for it too", () =>
    {
        expect(signaller.isAlive(99999999)).toBe(false);
    });

    test("pids the platform rejects outright (NaN, fractional, beyond int32) read as not alive rather than throwing", () =>
    {
        // process.kill refuses these before any syscall with a non-EPERM
        // error, and isAlive folds every non-EPERM failure into "no such
        // process to conflict with".
        expect(signaller.isAlive(Number.NaN)).toBe(false);
        expect(signaller.isAlive(3.14)).toBe(false);
        expect(signaller.isAlive(Number.MAX_SAFE_INTEGER)).toBe(false);
    });
});

describe("ProcessSignaller.terminate — SIGTERM with delivered / already-gone semantics", () =>
{
    test("returns true for a live child, and the delivered SIGTERM is what ends it", async () =>
    {
        const child = spawnIdlingChild();

        expect(signaller.terminate(child.pid)).toBe(true);

        await awaitExitWithin(child, "Waiting for the SIGTERMed child");

        // The signal code pins the path: the child died from the SIGTERM
        // this call delivered, not from any other ending.
        expect(child.signalCode).toBe("SIGTERM");
    });

    test("returns false for a pid that no longer exists — ESRCH means the goal is already achieved, not a failure", async () =>
    {
        const exitedPid = await spawnAndReapChild();

        expect(signaller.terminate(exitedPid)).toBe(false);
    });

    // Signalling pid 1 without permission is denied by the kernel before
    // any delivery happens, so nothing is actually signalled. Whenever
    // this process COULD signal pid 1 — root, or a non-root uid that owns
    // a container's init (`docker run --user`) — the SIGTERM would
    // genuinely reach it, which is never acceptable from a test: hence
    // the permission-probe skip rather than a uid check.
    test.skipIf(canSignalPidOne)(
        "rethrows EPERM for a process we may not signal — a refusal is a genuine inability, not an absence",
        () =>
        {
            let caughtError: unknown = null;

            try
            {
                signaller.terminate(1);
            }
            catch (signalError)
            {
                caughtError = signalError;
            }

            expect((caughtError as NodeJS.ErrnoException | null)?.code).toBe("EPERM");
        }
    );

    test("rethrows the platform's rejection of an out-of-domain pid (NaN) — invalid input is not mistaken for an absent process", () =>
    {
        let caughtError: unknown = null;

        try
        {
            signaller.terminate(Number.NaN);
        }
        catch (signalError)
        {
            caughtError = signalError;
        }

        // Only ESRCH maps to false; the platform's argument rejection must
        // escape unwrapped rather than masquerade as "already gone".
        expect((caughtError as NodeJS.ErrnoException | null)?.code).toBe("ERR_INVALID_ARG_TYPE");
    });
});

describe("ProcessSignaller.kill — SIGKILL, the unrefusable ending", () =>
{
    test("returns false for a pid that no longer exists — same ESRCH tolerance as terminate", async () =>
    {
        const exitedPid = await spawnAndReapChild();

        expect(signaller.kill(exitedPid)).toBe(false);
    });

    test("ends a child that ignores SIGTERM — terminate reports delivery yet the child survives, kill actually ends it", async () =>
    {
        const child = await spawnSigtermIgnoringChild();

        // Delivered is not the same as effective: the call succeeds even
        // though the child's handler swallows the signal.
        expect(signaller.terminate(child.pid)).toBe(true);

        // Give the SIGTERM time to have acted if the child were going to
        // honour it, then confirm it shrugged the signal off.
        await Bun.sleep(150);
        expect(signaller.isAlive(child.pid)).toBe(true);

        expect(signaller.kill(child.pid)).toBe(true);

        await awaitExitWithin(child, "Waiting for the SIGKILLed child");

        // SIGKILL — not the earlier, ignored SIGTERM — is what ended it.
        expect(child.signalCode).toBe("SIGKILL");
    });
});
