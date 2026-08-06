import { afterEach } from "bun:test";

import { ProcessSignaller } from "@voltis/modules/Server/Instance/ProcessSignaller";
import { ServerPidFile } from "@voltis/modules/Server/Instance/ServerPidFile";
import { ServerStatusFile } from "@voltis/modules/Server/Instance/ServerStatusFile";

/**
 * Guaranteed teardown for servers started DETACHED — the one process shape
 * no other harness can reach. `server:start` spawns its child into its own
 * session, so it sits outside the test runner's process group entirely:
 * `SubprocessApp`'s group kill can never touch it, and a test that fails
 * between `server:start` and `server:stop` would otherwise leak a live HTTP
 * server past the end of the whole run.
 *
 * Usage: register EVERY app root a test may start a detached server from
 * BEFORE the first start command runs, and call `installTeardown()` at the
 * top of the describe block AHEAD of
 * `FeatureTestHarness.installIsolation()` — Bun runs afterEach hooks in
 * registration order, and the reaper must read the pid file before the
 * isolation hook removes the composed root it lives in.
 *
 * Reaping never throws: a teardown failure is reported as a warning line,
 * so it can never mask the test failure that caused the leak in the first
 * place.
 */
export class DetachedServerReaper
{
    private static readonly registeredRoots = new Set<string>();

    // SIGKILL is uncatchable, so a killed pid disappears promptly (the only
    // residue is the moment before the runner reaps the zombie). The
    // bounded confirmation wait guards against a wedged process hanging the
    // teardown — it is never a graceful-shutdown allowance.
    private static readonly KILL_CONFIRM_TIMEOUT_MS: number = 5_000;
    private static readonly KILL_POLL_INTERVAL_MS: number = 50;

    /** Track an app root whose pid file the teardown must sweep. Idempotent. */
    public static registerRoot(applicationRoot: string): void
    {
        DetachedServerReaper.registeredRoots.add(applicationRoot);
    }

    /**
     * Install the guaranteed-reap afterEach for the enclosing describe
     * block. Call once at the top of the block, before
     * `FeatureTestHarness.installIsolation()` (see the class docblock for
     * why the order matters).
     */
    public static installTeardown(): void
    {
        afterEach(async () => {
            await DetachedServerReaper.reapAll();
        });
    }

    /**
     * Kill any live detached server recorded under a registered root and
     * remove its instance files, then forget the roots — each test
     * registers its own. Every root is reaped independently and no failure
     * escapes as a throw.
     */
    public static async reapAll(): Promise<void>
    {
        const rootsToReap = [...DetachedServerReaper.registeredRoots];
        DetachedServerReaper.registeredRoots.clear();

        for (const applicationRoot of rootsToReap)
        {
            await DetachedServerReaper.reapRoot(applicationRoot);
        }
    }

    private static async reapRoot(applicationRoot: string): Promise<void>
    {
        try
        {
            const pidFile = new ServerPidFile(applicationRoot);
            const statusFile = new ServerStatusFile(applicationRoot);
            const signaller = new ProcessSignaller();
            const recordedPid = pidFile.read();

            if (recordedPid !== null && signaller.isAlive(recordedPid) === true)
            {
                // Direct SIGKILL to the recorded pid: the detached child is
                // its own session leader, so there is no group to signal —
                // the pid file is the only handle anything still holds.
                // `kill` treats ESRCH (exited between the liveness check
                // and the signal) as already-gone.
                signaller.kill(recordedPid);
                await DetachedServerReaper.confirmProcessGone(recordedPid, signaller, applicationRoot);
            }

            // Both removals are idempotent — sweeping an already-clean root
            // is a no-op, so registering a root "just in case" costs nothing.
            pidFile.remove();
            statusFile.remove();
        }
        catch (reapError)
        {
            console.warn(
                `DetachedServerReaper: reaping '${applicationRoot}' failed — a detached server may have ` +
                `leaked. Cause: ${reapError instanceof Error ? reapError.message : String(reapError)}`
            );
        }
    }

    private static async confirmProcessGone(
        killedPid: number,
        signaller: ProcessSignaller,
        applicationRoot: string
    ): Promise<void>
    {
        const confirmationDeadline = performance.now() + DetachedServerReaper.KILL_CONFIRM_TIMEOUT_MS;

        while (performance.now() < confirmationDeadline)
        {
            if (signaller.isAlive(killedPid) === false)
            {
                return;
            }

            await Bun.sleep(DetachedServerReaper.KILL_POLL_INTERVAL_MS);
        }

        console.warn(
            `DetachedServerReaper: pid ${killedPid} (root '${applicationRoot}') still looked alive ` +
            `${DetachedServerReaper.KILL_CONFIRM_TIMEOUT_MS}ms after SIGKILL — inspect it manually.`
        );
    }
}
