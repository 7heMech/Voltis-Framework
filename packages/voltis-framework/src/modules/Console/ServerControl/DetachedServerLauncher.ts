import { closeSync, existsSync } from "node:fs";

import { DetachedProcessSpawner } from "@voltis/modules/Console/ServerControl/DetachedProcessSpawner";
import type { SpawnedDetachedProcess } from "@voltis/modules/Console/ServerControl/DetachedProcessSpawner";
import type { ResolvedServerEntry } from "@voltis/modules/Console/ServerControl/EntryResolver";
import { ServerCaptureLog } from "@voltis/modules/Console/ServerControl/ServerCaptureLog";
import { ServerHttpProbe } from "@voltis/modules/Console/ServerControl/ServerHttpProbe";
import type { ServerProbeResult } from "@voltis/modules/Console/ServerControl/ServerHttpProbe";
import { ProcessSignaller } from "@voltis/modules/Server/Instance/ProcessSignaller";
import { ServerPidFile } from "@voltis/modules/Server/Instance/ServerPidFile";
import { ServerStatusFile } from "@voltis/modules/Server/Instance/ServerStatusFile";

export type LaunchReport =
    | { readonly outcome: "entry-missing"; readonly attemptedPath: string }
    | { readonly outcome: "already-running"; readonly pid: number }
    | {
        readonly outcome: "started";
        readonly pid: number;
        readonly url: string;
        readonly entryRelativePath: string;
        readonly probe: ServerProbeResult;
        readonly capturePath: string;
        readonly pidFilePath: string;
        readonly statusFilePath: string;
        readonly logFiles: readonly string[];
    }
    | {
        readonly outcome: "boot-failed";
        /** `null` when the child's exit settled without a usable code. */
        readonly exitCode: number | null;
        readonly captureTail: string;
        readonly capturePath: string;
    }
    | {
        readonly outcome: "readiness-timed-out";
        readonly waitedMs: number;
        /** Whether the terminate/kill sweep confirmed the child gone. */
        readonly childTerminated: boolean;
        readonly captureTail: string;
        readonly capturePath: string;
    };

export type DetachedServerLauncherOptions = {
    readonly basePath: string;
    readonly pidFile?: ServerPidFile;
    readonly statusFile?: ServerStatusFile;
    readonly signaller?: ProcessSignaller;
    readonly spawner?: DetachedProcessSpawner;
    readonly probe?: ServerHttpProbe;
    readonly captureLog?: ServerCaptureLog;
};

/**
 * The `server:start` engine: spawn the app entry as a detached child,
 * confirm it is genuinely up (status file written by OUR child, then a
 * live HTTP probe), and report a checklist-ready result.
 *
 * All-or-nothing by contract: a launch that cannot confirm readiness —
 * the child died booting, or the readiness budget expired — terminates
 * the child, removes any instance files it created, and reports the
 * failure with the child's captured output. `server:start` either
 * hands back a serving instance or leaves nothing behind.
 */
export class DetachedServerLauncher
{
    public static readonly displayName: string = "DetachedServerLauncher";

    /**
     * Generous by design — a cold TypeScript boot compiles the
     * dependency map before it can bind, and a dead child fails the
     * wait immediately regardless of the budget.
     */
    public static readonly START_READINESS_TIMEOUT_MS: number = 30_000;

    private static readonly READINESS_POLL_INTERVAL_MS: number = 150;
    private static readonly TERMINATE_WAIT_MS: number = 5_000;
    private static readonly FORCED_KILL_WAIT_MS: number = 2_000;

    private readonly basePath: string;
    private readonly pidFile: ServerPidFile;
    private readonly statusFile: ServerStatusFile;
    private readonly signaller: ProcessSignaller;
    private readonly spawner: DetachedProcessSpawner;
    private readonly probe: ServerHttpProbe;
    private readonly captureLog: ServerCaptureLog;

    public constructor(options: DetachedServerLauncherOptions)
    {
        this.basePath = options.basePath;
        this.pidFile = options.pidFile ?? new ServerPidFile(options.basePath);
        this.statusFile = options.statusFile ?? new ServerStatusFile(options.basePath);
        this.signaller = options.signaller ?? new ProcessSignaller();
        this.spawner = options.spawner ?? new DetachedProcessSpawner();
        this.probe = options.probe ?? new ServerHttpProbe();
        this.captureLog = options.captureLog ?? new ServerCaptureLog(options.basePath);
    }

    public async launch(options: {
        readonly entry: ResolvedServerEntry;
        readonly readinessTimeoutMs?: number;
    }): Promise<LaunchReport>
    {
        if (existsSync(options.entry.absolutePath) === false)
        {
            return { outcome: "entry-missing", attemptedPath: options.entry.absolutePath };
        }

        const existingPid = this.pidFile.read();

        if (existingPid !== null && this.signaller.isAlive(existingPid) === true)
        {
            // Fast, friendly refusal — and even if this races a
            // concurrent start, the in-server single-instance guard
            // remains the authority.
            return { outcome: "already-running", pid: existingPid };
        }

        const captureOffsetBeforeSpawn = this.captureLog.sizeNow();
        const spawnedChild = this.spawnDetachedChild(options.entry);
        const childExit: { settled: boolean; code: number | null } = { settled: false, code: null };

        spawnedChild.exited.then(
            (exitCode) =>
            {
                childExit.settled = true;
                childExit.code = exitCode;
            },
            () =>
            {
                // The exit is still the fact that matters; a rejection
                // only means the code is unknown — recorded as null.
                childExit.settled = true;
                childExit.code = null;
            }
        );

        const readinessTimeoutMs = options.readinessTimeoutMs ?? DetachedServerLauncher.START_READINESS_TIMEOUT_MS;
        const readinessDeadline = performance.now() + readinessTimeoutMs;

        for (;;)
        {
            if (childExit.settled === true)
            {
                this.removeInstanceFilesOwnedBy(spawnedChild.pid);

                return {
                    outcome: "boot-failed",
                    exitCode: childExit.code,
                    captureTail: this.captureLog.tailFrom(captureOffsetBeforeSpawn),
                    capturePath: this.captureLog.path,
                };
            }

            const snapshot = this.statusFile.read();

            // Never trust a stale snapshot from a previous instance —
            // readiness means OUR child published its record.
            if (snapshot !== null && snapshot.pid === spawnedChild.pid)
            {
                const probeResult = await this.probe.probe(snapshot.url);

                return {
                    outcome: "started",
                    pid: spawnedChild.pid,
                    url: snapshot.url,
                    entryRelativePath: options.entry.relativePath,
                    probe: probeResult,
                    capturePath: this.captureLog.path,
                    pidFilePath: this.pidFile.path,
                    statusFilePath: this.statusFile.path,
                    logFiles: snapshot.logFiles,
                };
            }

            if (performance.now() >= readinessDeadline)
            {
                break;
            }

            await DetachedServerLauncher.delay(DetachedServerLauncher.READINESS_POLL_INTERVAL_MS);
        }

        // Boot failures must never silently detach: an unconfirmed child
        // is torn down, so the operator's terminal holds the whole truth.
        const childTerminated = await this.terminateUnreadyChild(spawnedChild);
        this.removeInstanceFilesOwnedBy(spawnedChild.pid);

        return {
            outcome: "readiness-timed-out",
            waitedMs: readinessTimeoutMs,
            childTerminated: childTerminated,
            captureTail: this.captureLog.tailFrom(captureOffsetBeforeSpawn),
            capturePath: this.captureLog.path,
        };
    }

    private spawnDetachedChild(entry: ResolvedServerEntry): SpawnedDetachedProcess
    {
        const captureFileDescriptor = this.captureLog.openForAppend();

        let spawnedChild: SpawnedDetachedProcess;

        try
        {
            spawnedChild = this.spawner.spawn({
                argumentVector: ["bun", entry.absolutePath, "serve", "--detached", "--no-ansi"],
                workingDirectory: this.basePath,
                stdioFileDescriptor: captureFileDescriptor,
            });
        }
        finally
        {
            // The child duplicates the fd at spawn time; the parent's own
            // copy is closed on every path so a failed spawn cannot leak it.
            closeSync(captureFileDescriptor);
        }

        spawnedChild.unref();

        return spawnedChild;
    }

    private async terminateUnreadyChild(spawnedChild: SpawnedDetachedProcess): Promise<boolean>
    {
        spawnedChild.kill("SIGTERM");

        const exitedGracefully = await DetachedServerLauncher.settledWithin(
            spawnedChild.exited,
            DetachedServerLauncher.TERMINATE_WAIT_MS
        );

        if (exitedGracefully === true)
        {
            return true;
        }

        spawnedChild.kill("SIGKILL");

        return DetachedServerLauncher.settledWithin(spawnedChild.exited, DetachedServerLauncher.FORCED_KILL_WAIT_MS);
    }

    /**
     * Remove only files OUR child owns — a concurrent instance's record
     * must never be swept by a failed launch.
     */
    private removeInstanceFilesOwnedBy(childPid: number): void
    {
        if (this.pidFile.read() === childPid)
        {
            this.pidFile.remove();
        }

        const snapshot = this.statusFile.read();

        if (snapshot !== null && snapshot.pid === childPid)
        {
            this.statusFile.remove();
        }
    }

    private static delay(milliseconds: number): Promise<void>
    {
        return new Promise<void>((resolve) =>
        {
            setTimeout(resolve, milliseconds);
        });
    }

    /**
     * Whether the promise settles (either way) within the window — the
     * timer is always cleared so an abandoned wait never pins the event
     * loop, and a rejection counts as settled (observing it here keeps
     * the runtime's unhandled-rejection report quiet for a promise this
     * method deliberately raced).
     */
    private static async settledWithin(promise: Promise<unknown>, timeoutMs: number): Promise<boolean>
    {
        let timer: ReturnType<typeof setTimeout> | null = null;

        try
        {
            return await Promise.race([
                promise.then(() => true, () => true),
                new Promise<boolean>((resolve) =>
                {
                    timer = setTimeout(() => resolve(false), timeoutMs);
                }),
            ]);
        }
        finally
        {
            if (timer !== null)
            {
                clearTimeout(timer);
            }
        }
    }
}
