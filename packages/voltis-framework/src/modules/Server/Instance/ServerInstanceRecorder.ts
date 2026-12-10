import { Clock } from "voltis/datetime";

import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { ServerAlreadyRunningError } from "@voltis/modules/Server/Errors/ServerAlreadyRunningError";
import { ProcessSignaller } from "@voltis/modules/Server/Instance/ProcessSignaller";
import { ServerPidFile } from "@voltis/modules/Server/Instance/ServerPidFile";
import { ServerStatusFile } from "@voltis/modules/Server/Instance/ServerStatusFile";
import type { ServerStatusSnapshot } from "@voltis/modules/Server/Instance/ServerStatusFile";
import { log } from "@voltis/modules/Logging/Helpers/log";

/** Identity known at boot time, before the listener binds. */
export type ServerInstanceMetadata = {
    readonly appName: string;
    readonly environment: string;
    readonly resolvedShutdownTimeoutMs: number;
    readonly entry: string;
    readonly logFiles: readonly string[];
};

/** Where the server actually bound — known only after `Bun.serve` returns. */
export type ServerBoundAddress = {
    readonly hostname: string;
    readonly port: number;
    readonly url: string;
};

export type LiveInstanceCounters = {
    readonly requestsServed: number;
    readonly activeRequests: number;
};

export type ServerInstanceRecorderOptions = {
    readonly basePath: string;
    readonly metadata: ServerInstanceMetadata;
    readonly pidFile?: ServerPidFile;
    readonly statusFile?: ServerStatusFile;
    readonly signaller?: ProcessSignaller;
    /**
     * Test seam only: overrides the heartbeat cadence so refresh
     * behaviour is observable without waiting out the production
     * interval. Production callers never pass it —
     * {@link ServerInstanceRecorder.HEARTBEAT_INTERVAL_MS} is the
     * contract.
     */
    readonly heartbeatIntervalMs?: number;
};

/**
 * Owns the on-disk record of a running server instance: the
 * single-instance guard against the pid file, the status/heartbeat
 * snapshot, and their teardown. `ServerManager` drives it around the
 * bind — guard before, record after, release on stop — so one app
 * directory can never serve twice, however the second attempt was
 * launched (`serve`, `bun main.ts`, or a detached `server:start`).
 */
export class ServerInstanceRecorder
{
    public static readonly displayName: string = "ServerInstanceRecorder";

    /**
     * Snapshot refresh cadence. The heartbeat only keeps the status
     * file's counters fresh and proves recency — nothing waits on a
     * tick, so the cadence trades staleness of `server:status` stats
     * against write churn. Public because `server:stop` derives its
     * identity-corroboration freshness window from it.
     */
    public static readonly HEARTBEAT_INTERVAL_MS: number = 30_000;

    private readonly pidFile: ServerPidFile;
    private readonly statusFile: ServerStatusFile;
    private readonly signaller: ProcessSignaller;
    private readonly metadata: ServerInstanceMetadata;
    private readonly heartbeatIntervalMs: number;
    private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    private startedAtIso: string | null = null;
    private boundAddress: ServerBoundAddress | null = null;
    private readCounters: (() => LiveInstanceCounters) | null = null;
    private recorded: boolean = false;
    private heartbeatFailureLogged: boolean = false;
    /**
     * True once a fatal failure has begun to end the process: from then on
     * the record is left on disk, and recordStopped() removes nothing.
     */
    private endedByFatalFailure: boolean = false;

    public constructor(options: ServerInstanceRecorderOptions)
    {
        this.pidFile = options.pidFile ?? new ServerPidFile(options.basePath);
        this.statusFile = options.statusFile ?? new ServerStatusFile(options.basePath);
        this.signaller = options.signaller ?? new ProcessSignaller();
        this.metadata = options.metadata;
        this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? ServerInstanceRecorder.HEARTBEAT_INTERVAL_MS;
    }

    /**
     * The single-instance guard, run BEFORE the bind. A live foreign
     * pid refuses the start; a dead one is a stale leftover from a
     * force-exit or SIGKILL and is overwritten with a warning; our own
     * pid can never conflict with us (an in-process restart whose
     * previous teardown was abandoned) and is tolerated the same way.
     */
    public assertNoLiveInstance(): void
    {
        const existingPid = this.pidFile.read();

        if (existingPid === null)
        {
            return;
        }

        if (existingPid === process.pid)
        {
            log().channel("Server").warn(
                `The instance lock at '${this.pidFile.path}' already names this process (${existingPid}) — ` +
                "a previous in-process teardown was abandoned; overwriting."
            );

            return;
        }

        if (this.signaller.isAlive(existingPid) === true)
        {
            throw new ServerAlreadyRunningError({
                existingPid: existingPid,
                pidFilePath: this.pidFile.path,
            });
        }

        log().channel("Server").warn(
            `Stale instance lock at '${this.pidFile.path}' — process ${existingPid} is no longer running ` +
            "(the previous instance crashed or was force-killed); overwriting."
        );
    }

    /**
     * Publish the instance: pid file, the first status snapshot (which
     * doubles as `server:start`'s readiness signal — written only after
     * a successful bind), and the unref'd heartbeat that keeps the
     * snapshot's counters fresh without pinning the event loop.
     */
    public recordStarted(boundAddress: ServerBoundAddress, readCounters: () => LiveInstanceCounters): void
    {
        this.boundAddress = boundAddress;
        this.readCounters = readCounters;
        this.startedAtIso = Clock.now().toIso();
        this.heartbeatFailureLogged = false;

        this.pidFile.write(process.pid);

        try
        {
            this.statusFile.write(this.composeSnapshot());
        }
        catch (snapshotError)
        {
            // A half-published instance must not leave the lock behind:
            // the pid file alone would claim a server whose start is about
            // to fail, and `recorded` never flips true on this path, so
            // recordStopped would not reclaim it either. Removal is
            // best-effort — stale detection covers anything it cannot
            // reach — and the original failure always propagates.
            try
            {
                this.pidFile.remove();
            }
            catch (removalError)
            {
                log().channel("Server").warn(
                    "Removing the instance lock after a failed status write also failed — " +
                    "stale detection will reclaim it on the next start.",
                    { error: ThrownValueDescriber.messageOf(removalError) }
                );
            }

            throw snapshotError;
        }

        this.recorded = true;

        this.heartbeatTimer = setInterval(() => this.refreshSnapshot(), this.heartbeatIntervalMs);
        this.heartbeatTimer.unref();

        log().channel("Server").debug(
            `Server instance recorded — pid ${process.pid}, lock '${this.pidFile.path}'.`
        );
    }

    /**
     * Tear the record down: stop the heartbeat and remove both files.
     * Idempotent and deliberately best-effort — this runs inside stop
     * `finally` blocks and run-failure paths, where a removal error must
     * be surfaced but never mask the original failure. A file that
     * cannot be removed is reclaimed by stale detection on the next
     * start.
     *
     * Once {@link recordEndedByFatalFailure} has been called, the files
     * are left where they are.
     */
    public recordStopped(): void
    {
        this.stopHeartbeat();

        if (this.recorded === false || this.endedByFatalFailure)
        {
            return;
        }

        try
        {
            this.pidFile.remove();
            this.statusFile.remove();
            this.recorded = false;

            log().channel("Server").debug("Server instance files removed.");
        }
        catch (removalError)
        {
            log().channel("Server").warn(
                "Removing the server instance files failed — stale detection will reclaim them on the next start.",
                { error: ThrownValueDescriber.messageOf(removalError) }
            );
        }
    }

    /**
     * Leaves the record on disk for a process a fatal failure is ending.
     * The heartbeat stops and both files stay, so `server:status` finds a
     * pid file naming a dead process and reports that the instance exited
     * uncleanly, with this record's last snapshot beside it.
     *
     * A fatal failure can arrive after a shutdown has already removed the
     * files. They are then written again, unless another instance has
     * taken the lock since. An instance that never recorded itself has no
     * record to leave. Idempotent.
     */
    public recordEndedByFatalFailure(): void
    {
        this.endedByFatalFailure = true;
        this.stopHeartbeat();

        if (this.recorded)
        {
            // One last snapshot, so the record shows the counters as they
            // were when the failure arrived.
            this.refreshSnapshot();

            return;
        }

        if (this.startedAtIso === null)
        {
            return;
        }

        this.restoreRemovedRecord();
    }

    private stopHeartbeat(): void
    {
        if (this.heartbeatTimer !== null)
        {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
        }
    }

    /**
     * Writes both files again after a shutdown removed them, the pid file
     * first. Best-effort, and the warning says what `server:status` will
     * then report: an unclean exit with no snapshot when only the status
     * file failed, and a clean stop, though a fatal failure ended the
     * server, when the pid file failed too. Either way the fatal failure's
     * own log record says how the process ended.
     */
    private restoreRemovedRecord(): void
    {
        let isPidFileWritten = false;

        try
        {
            const lockHolderPid = this.pidFile.read();

            if (lockHolderPid !== null && lockHolderPid !== process.pid)
            {
                log().channel("Server").debug(
                    "A fatal failure is ending this process, and its pid and status files, which the shutdown " +
                    `had already removed, were not written back: another instance (${lockHolderPid}) has taken ` +
                    `the lock at '${this.pidFile.path}', so 'server:status' reports on that instance.`
                );

                return;
            }

            this.pidFile.write(process.pid);
            isPidFileWritten = true;
            this.statusFile.write(this.composeSnapshot());
            this.recorded = true;
        }
        catch (restoreError)
        {
            const whatServerStatusReports = isPidFileWritten
                ? "Its status file could not be written back, though its pid file was, so 'server:status' will " +
                    "say the server exited uncleanly, without the last snapshot of its counters."
                : "Neither file could be written back, so 'server:status' will say the server stopped cleanly, " +
                    "though it did not.";

            log().channel("Server").warn(
                "A fatal failure is ending this process, and the shutdown had already removed its pid and status " +
                `files. ${whatServerStatusReports} The fatal failure's own log record says how the process ended.`,
                { error: ThrownValueDescriber.messageOf(restoreError) }
            );
        }
    }

    private refreshSnapshot(): void
    {
        try
        {
            this.statusFile.write(this.composeSnapshot());
            this.heartbeatFailureLogged = false;
        }
        catch (heartbeatError)
        {
            // First failure at warn so it is seen; repeats at debug so a
            // persistent condition (full disk) cannot flood the log every
            // five seconds. The stale heartbeat itself stays visible —
            // `server:status` annotates the snapshot's age.
            const errorDetail = {
                error: ThrownValueDescriber.messageOf(heartbeatError),
            };

            if (this.heartbeatFailureLogged === false)
            {
                this.heartbeatFailureLogged = true;
                log().channel("Server").warn("Refreshing the server status snapshot failed.", errorDetail);
            }
            else
            {
                log().channel("Server").debug("Refreshing the server status snapshot failed again.", errorDetail);
            }
        }
    }

    private composeSnapshot(): ServerStatusSnapshot
    {
        // recordStarted assigns all three before the first call; the
        // non-null assertions are structural, not hopeful.
        const boundAddress = this.boundAddress!;
        const counters = this.readCounters!();

        return {
            pid: process.pid,
            startedAt: this.startedAtIso!,
            heartbeatAt: Clock.now().toIso(),
            hostname: boundAddress.hostname,
            port: boundAddress.port,
            url: boundAddress.url,
            appName: this.metadata.appName,
            environment: this.metadata.environment,
            requestsServed: counters.requestsServed,
            activeRequests: counters.activeRequests,
            resolvedShutdownTimeoutMs: this.metadata.resolvedShutdownTimeoutMs,
            entry: this.metadata.entry,
            logFiles: this.metadata.logFiles,
        };
    }
}
