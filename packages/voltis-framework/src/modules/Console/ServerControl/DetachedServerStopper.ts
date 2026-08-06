import { existsSync } from "node:fs";

import { Clock, Instant } from "voltis/datetime";

import { ProcessSignaller } from "@voltis/modules/Server/Instance/ProcessSignaller";
import { ServerInstanceRecorder } from "@voltis/modules/Server/Instance/ServerInstanceRecorder";
import { ServerPidFile } from "@voltis/modules/Server/Instance/ServerPidFile";
import { ServerStatusFile } from "@voltis/modules/Server/Instance/ServerStatusFile";
import type { ServerStatusSnapshot } from "@voltis/modules/Server/Instance/ServerStatusFile";

export type StopReport =
    | { readonly outcome: "not-running"; readonly cleanedStaleFiles: boolean }
    | { readonly outcome: "stopped"; readonly pid: number; readonly forced: boolean; readonly waitedMs: number }
    | { readonly outcome: "kill-skipped-uncorroborated"; readonly pid: number; readonly waitedMs: number }
    | { readonly outcome: "still-running"; readonly pid: number; readonly waitedMs: number }
    | { readonly outcome: "unsignallable"; readonly pid: number; readonly reason: string };

export type DetachedServerStopperOptions = {
    readonly basePath: string;
    readonly pidFile?: ServerPidFile;
    readonly statusFile?: ServerStatusFile;
    readonly signaller?: ProcessSignaller;
};

/**
 * The `server:stop` engine: pid file → liveness → SIGTERM → bounded
 * wait → SIGKILL escalation → file cleanup, as a typed report the
 * command renders.
 *
 * Liveness is always polled against the PID, never the files — the
 * dying server deletes its own record mid-sequence, so file absence
 * proves nothing about the process. SIGKILL is corroborated-only: PIDs
 * recycle, so the hard kill fires only when the status snapshot proved
 * at stop time that this pid is our server (matching pid, fresh
 * heartbeat). An uncorroborated survivor gets SIGTERM only and the
 * report says so.
 */
export class DetachedServerStopper
{
    public static readonly displayName: string = "DetachedServerStopper";

    /**
     * The wait when the server's own status file could not supply its
     * resolved shutdown budget: the framework's 30s default plus the
     * same buffer a self-reported budget receives.
     */
    public static readonly FALLBACK_WAIT_MS: number = 35_000;

    /**
     * Head-room on top of the server's self-reported shutdown budget —
     * the drain may use its full allowance, and the exit itself takes a
     * moment beyond it.
     */
    public static readonly SHUTDOWN_BUDGET_BUFFER_MS: number = 5_000;

    /**
     * How recent the snapshot's heartbeat must be to corroborate the
     * pid's identity: three missed beats plus slack. Older than this,
     * the snapshot no longer proves the pid is ours — the process may
     * have died and the OS recycled its pid.
     */
    public static readonly HEARTBEAT_FRESHNESS_WINDOW_MS: number =
        ServerInstanceRecorder.HEARTBEAT_INTERVAL_MS * 3 + 10_000;

    private static readonly LIVENESS_POLL_INTERVAL_MS: number = 150;
    private static readonly FORCED_KILL_WAIT_MS: number = 2_000;

    private readonly pidFile: ServerPidFile;
    private readonly statusFile: ServerStatusFile;
    private readonly signaller: ProcessSignaller;

    public constructor(options: DetachedServerStopperOptions)
    {
        this.pidFile = options.pidFile ?? new ServerPidFile(options.basePath);
        this.statusFile = options.statusFile ?? new ServerStatusFile(options.basePath);
        this.signaller = options.signaller ?? new ProcessSignaller();
    }

    public async stop(options?: { readonly timeoutOverrideMs?: number }): Promise<StopReport>
    {
        const recordedPid = this.pidFile.read();

        if (recordedPid === null)
        {
            return this.concludeNotRunning();
        }

        if (this.signaller.isAlive(recordedPid) === false)
        {
            this.removeInstanceFiles();

            return { outcome: "not-running", cleanedStaleFiles: true };
        }

        // Identity is established NOW, before any signal: the snapshot
        // may legitimately disappear mid-shutdown (the dying server
        // removes its own files after the HTTP drain), so corroboration
        // read later would wrongly lapse exactly when the SIGKILL
        // escalation matters most — a hung shutdown hook.
        const snapshot = this.statusFile.read();
        const identityCorroborated = this.corroboratesIdentity(snapshot, recordedPid);
        const waitBudgetMs = this.resolveWaitBudget(options?.timeoutOverrideMs, snapshot, recordedPid);

        try
        {
            const signalDelivered = this.signaller.terminate(recordedPid);

            if (signalDelivered === false)
            {
                // Gone between the liveness check and the signal — the
                // goal is already achieved.
                this.removeInstanceFiles();

                return { outcome: "stopped", pid: recordedPid, forced: false, waitedMs: 0 };
            }
        }
        catch (signalError)
        {
            return {
                outcome: "unsignallable",
                pid: recordedPid,
                reason: signalError instanceof Error ? signalError.message : String(signalError),
            };
        }

        const gracefulWait = await this.pollUntilDead(recordedPid, waitBudgetMs);

        if (gracefulWait.dead === true)
        {
            // A clean sequence removed its own files; this sweeps the
            // leftovers of a force-exit inside the child.
            this.removeInstanceFiles();

            return { outcome: "stopped", pid: recordedPid, forced: false, waitedMs: gracefulWait.elapsedMs };
        }

        if (identityCorroborated === false)
        {
            return { outcome: "kill-skipped-uncorroborated", pid: recordedPid, waitedMs: gracefulWait.elapsedMs };
        }

        try
        {
            this.signaller.kill(recordedPid);
        }
        catch (killError)
        {
            return {
                outcome: "unsignallable",
                pid: recordedPid,
                reason: killError instanceof Error ? killError.message : String(killError),
            };
        }

        const forcedWait = await this.pollUntilDead(recordedPid, DetachedServerStopper.FORCED_KILL_WAIT_MS);

        if (forcedWait.dead === true)
        {
            this.removeInstanceFiles();

            return {
                outcome: "stopped",
                pid: recordedPid,
                forced: true,
                waitedMs: gracefulWait.elapsedMs + forcedWait.elapsedMs,
            };
        }

        return {
            outcome: "still-running",
            pid: recordedPid,
            waitedMs: gracefulWait.elapsedMs + forcedWait.elapsedMs,
        };
    }

    /**
     * No usable pid — but a malformed pid file or an orphaned status
     * file may still be present, and stopping is the moment to sweep
     * them.
     */
    private concludeNotRunning(): StopReport
    {
        const hadLeftoverFiles = existsSync(this.pidFile.path) === true || existsSync(this.statusFile.path) === true;

        this.removeInstanceFiles();

        return { outcome: "not-running", cleanedStaleFiles: hadLeftoverFiles };
    }

    private removeInstanceFiles(): void
    {
        this.pidFile.remove();
        this.statusFile.remove();
    }

    private corroboratesIdentity(snapshot: ServerStatusSnapshot | null, recordedPid: number): boolean
    {
        if (snapshot === null || snapshot.pid !== recordedPid)
        {
            return false;
        }

        // An unparseable heartbeat cannot corroborate anything — the
        // freshness judgement honestly lapses with it.
        const parsedHeartbeat = Instant.tryFromIso(snapshot.heartbeatAt);

        if (parsedHeartbeat.ok === false)
        {
            return false;
        }

        const heartbeatAgeMs = Clock.now().toEpochMilliseconds() - parsedHeartbeat.value.toEpochMilliseconds();

        // Bounded on BOTH sides: a future-dated heartbeat — the wall
        // clock stepped back since the write (NTP correction, VM
        // resume), or an edited file — is as uncorroborating as a stale
        // one. A one-sided check would let it corroborate SIGKILL
        // forever, precisely the recycled-pid case the gate exists for.
        return Math.abs(heartbeatAgeMs) <= DetachedServerStopper.HEARTBEAT_FRESHNESS_WINDOW_MS;
    }

    private resolveWaitBudget(
        timeoutOverrideMs: number | undefined,
        snapshot: ServerStatusSnapshot | null,
        recordedPid: number
    ): number
    {
        if (timeoutOverrideMs !== undefined)
        {
            return timeoutOverrideMs;
        }

        if (snapshot !== null && snapshot.pid === recordedPid)
        {
            return snapshot.resolvedShutdownTimeoutMs + DetachedServerStopper.SHUTDOWN_BUDGET_BUFFER_MS;
        }

        return DetachedServerStopper.FALLBACK_WAIT_MS;
    }

    private async pollUntilDead(pid: number, budgetMs: number): Promise<{ dead: boolean; elapsedMs: number }>
    {
        const startedAtMs = performance.now();

        for (;;)
        {
            if (this.signaller.isAlive(pid) === false)
            {
                return { dead: true, elapsedMs: Math.round(performance.now() - startedAtMs) };
            }

            const elapsedMs = performance.now() - startedAtMs;

            if (elapsedMs >= budgetMs)
            {
                return { dead: false, elapsedMs: Math.round(elapsedMs) };
            }

            await Bun.sleep(
                Math.min(DetachedServerStopper.LIVENESS_POLL_INTERVAL_MS, budgetMs - elapsedMs)
            );
        }
    }
}
