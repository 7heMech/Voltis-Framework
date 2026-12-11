import { afterEach } from "bun:test";

import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { QueuePidFile } from "#voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "#voltis/modules/Queue/Supervisor/QueueStatusFile";
import { ProcessSignaller } from "#voltis/modules/Server/Instance/ProcessSignaller";

/**
 * Guaranteed teardown for the queue supervisors a test starts with
 * `queue:start`, and their workers. `queue:start` spawns its supervisor
 * into a session of its own, outside the test runner's process group, so
 * `SubprocessApp`'s teardown never reaches it, and a test that fails
 * between `queue:start` and `queue:stop` would leave a supervisor
 * restarting workers past the end of the run.
 *
 * Usage: register every app root a test may start a supervisor from
 * before its first `queue:start`, and call {@link installTeardown} at the
 * top of the describe block, before any hook that removes the composed
 * roots (Bun runs `afterEach` hooks in registration order, and the reaper
 * reads its files from them).
 *
 * Reaping SIGKILLs the supervisor's process group first, which its
 * workers share (the supervisor leads its session, and starts its workers
 * without a session of their own), so a worker it started but never
 * recorded goes with it, and an unreadable status file cannot stop the
 * kill; then every worker its status file records that is still alive,
 * one by one, in case one left the group; then removes the files. It never
 * throws: a failure is written as a warning line, so it cannot hide the
 * test failure that caused the leak.
 */
export class DetachedQueueReaper
{
    public static readonly displayName: string = "DetachedQueueReaper";

    /** How long a SIGKILLed process may take to be gone before the reaper warns of it; never a graceful stop. */
    public static readonly KILL_CONFIRM_TIMEOUT_MS: number = 5_000;

    private static readonly KILL_POLL_INTERVAL_MS: number = 50;

    /** What a failed kill step may leave behind. */
    private static readonly LEFT_RUNNING: string = "so a queue supervisor or worker may have been left running";

    /** What a failed removal of the files leaves behind. */
    private static readonly FILES_LEFT: string = "so a later queue:start or queue:stop there may read them";

    private static readonly registeredRoots: Set<string> = new Set();

    /** Tracks an app root whose queue files the teardown sweeps. Idempotent. */
    public static registerRoot(applicationRoot: string): void
    {
        DetachedQueueReaper.registeredRoots.add(applicationRoot);
    }

    /** Installs the reap as an `afterEach` of the enclosing describe block (see the class docblock for where). */
    public static installTeardown(): void
    {
        afterEach(async () =>
        {
            await DetachedQueueReaper.reapAll();
        });
    }

    /**
     * Kills every supervisor and worker recorded under a registered root
     * and removes its files, then forgets the roots, since each test
     * registers its own. Answers the pids it found alive and killed.
     */
    public static async reapAll(): Promise<readonly number[]>
    {
        const rootsToReap = [...DetachedQueueReaper.registeredRoots];
        const killedPids: number[] = [];

        DetachedQueueReaper.registeredRoots.clear();

        for (const applicationRoot of rootsToReap)
        {
            killedPids.push(...await DetachedQueueReaper.reapRoot(applicationRoot));
        }

        return killedPids;
    }

    private static async reapRoot(applicationRoot: string): Promise<readonly number[]>
    {
        const signaller = new ProcessSignaller();
        const killedPids: number[] = [];
        const pidFile = new QueuePidFile(applicationRoot);
        const statusFile = new QueueStatusFile(applicationRoot);

        DetachedQueueReaper.attempt(applicationRoot, "kill the supervisor", DetachedQueueReaper.LEFT_RUNNING, () =>
        {
            const supervisorPid = pidFile.read();

            if (supervisorPid !== null && signaller.isAlive(supervisorPid))
            {
                DetachedQueueReaper.killProcessGroup(supervisorPid);
                killedPids.push(supervisorPid);
            }
        });
        DetachedQueueReaper.attempt(applicationRoot, "kill the workers the status file records", DetachedQueueReaper.LEFT_RUNNING, () =>
        {
            const statusReading = statusFile.read();

            if (statusReading.outcome === "unreadable")
            {
                throw new Error(`the status file cannot be read: ${statusReading.reason}`);
            }

            const recordedWorkers = statusReading.outcome === "read" ? statusReading.snapshot.workers : [];
            const workerPids = recordedWorkers.flatMap((worker) => worker.pid === null ? [] : [worker.pid]);

            for (const workerPid of workerPids)
            {
                if (signaller.isAlive(workerPid))
                {
                    signaller.kill(workerPid);
                    killedPids.push(workerPid);
                }
            }
        });

        for (const killedPid of killedPids)
        {
            await DetachedQueueReaper.confirmGone(killedPid, signaller, applicationRoot);
        }

        DetachedQueueReaper.attempt(applicationRoot, "remove the queue files", DetachedQueueReaper.FILES_LEFT, () =>
        {
            pidFile.remove();
            statusFile.remove();
        });

        return killedPids;
    }

    /**
     * Runs one step of a reap, writing a warning line, which says what the
     * failure may have left behind, rather than throwing when it fails.
     */
    private static attempt(applicationRoot: string, step: string, consequence: string, reapStep: () => void): void
    {
        try
        {
            reapStep();
        }
        catch (reapError)
        {
            console.warn(
                `DetachedQueueReaper: could not ${step} under '${applicationRoot}', ${consequence}. ` +
                `Cause: ${ThrownValueDescriber.messageOf(reapError)}`
            );
        }
    }

    /**
     * SIGKILLs the process group the supervisor leads, which its workers
     * share. A group already gone (ESRCH) is the goal reached.
     */
    private static killProcessGroup(supervisorPid: number): void
    {
        try
        {
            process.kill(-supervisorPid, "SIGKILL");
        }
        catch (groupKillError)
        {
            if ((groupKillError as NodeJS.ErrnoException).code !== "ESRCH")
            {
                throw groupKillError;
            }
        }
    }

    private static async confirmGone(killedPid: number, signaller: ProcessSignaller, applicationRoot: string): Promise<void>
    {
        const confirmationDeadline = performance.now() + DetachedQueueReaper.KILL_CONFIRM_TIMEOUT_MS;

        while (performance.now() < confirmationDeadline)
        {
            if (signaller.isAlive(killedPid) === false)
            {
                return;
            }

            await Bun.sleep(DetachedQueueReaper.KILL_POLL_INTERVAL_MS);
        }

        console.warn(
            `DetachedQueueReaper: pid ${killedPid} (root '${applicationRoot}') still looked alive ` +
            `${DetachedQueueReaper.KILL_CONFIRM_TIMEOUT_MS}ms after SIGKILL, so check it by hand.`
        );
    }
}
