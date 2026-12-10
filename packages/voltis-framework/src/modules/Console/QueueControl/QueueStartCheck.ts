import { closeSync } from "node:fs";

import { DetachedQueueLauncher } from "@voltis/modules/Console/QueueControl/DetachedQueueLauncher";
import type { ResolvedEntry } from "@voltis/modules/Console/ServerControl/EntryResolver";
import { QueueCaptureLog } from "@voltis/modules/Queue/Supervisor/QueueCaptureLog";
import { QueueSupervisor } from "@voltis/modules/Queue/Supervisor/QueueSupervisor";
import type { QueueStartOptions } from "@voltis/modules/Queue/Supervisor/Types/QueueStartOptions";
import { ExitSignalName } from "@voltis/modules/Server/Instance/ExitSignalName";
import { ProcessTerminator } from "@voltis/modules/Server/Instance/ProcessTerminator";
import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

/**
 * How a check that cannot start ended: it exited with a code, or a signal
 * ended it. `unknown` is for a process the runtime reported neither for,
 * which an exited process never is, so the report never invents one.
 */
export type QueueStartCheckEnding =
    | { readonly kind: "exited"; readonly exitCode: number }
    | { readonly kind: "signalled"; readonly signal: string }
    | { readonly kind: "unknown" };

export type QueueStartCheckReport =
    | { readonly outcome: "can-start" }
    | {
        readonly outcome: "cannot-start";
        readonly ending: QueueStartCheckEnding;
        readonly captureTail: string;
        readonly capturePath: string;
    }
    | {
        readonly outcome: "timed-out";
        readonly waitedMs: number;
        readonly captureTail: string;
        readonly capturePath: string;
    };

/**
 * Checks that the queue workers `queue:restart` is about to start could
 * start, before it stops the running ones: it runs `queue:work --check`
 * from the entry the workers will run, with the options they will be
 * started with, and waits for it to exit. The check boots the app, so it
 * finds what a bootless command cannot: a connection `config/queue.ts` does
 * not declare, a sync connection, missing tables, a lease thread that
 * cannot reach the database, an entry that no longer boots. Its output goes
 * to the queue's capture log, as a start's does.
 *
 * A check that passes does not promise the start: a worker can still fail
 * as it starts, for a reason that comes up only then.
 */
export class QueueStartCheck
{
    public static readonly displayName: string = "QueueStartCheck";

    /** As long as a start waits for its workers, since the check boots the app as each of them does. */
    public static readonly CHECK_TIMEOUT_MS: number = DetachedQueueLauncher.START_READINESS_TIMEOUT_MS;

    private readonly basePath: string;
    private readonly captureLog: QueueCaptureLog;

    public constructor(options: { readonly basePath: string; readonly captureLog?: QueueCaptureLog })
    {
        this.basePath = options.basePath;
        this.captureLog = options.captureLog ?? new QueueCaptureLog(options.basePath);
    }

    public async check(options: {
        readonly entry: ResolvedEntry;
        readonly startOptions: QueueStartOptions;
        readonly timeoutMs?: number;
    }): Promise<QueueStartCheckReport>
    {
        const timeoutMs = options.timeoutMs ?? QueueStartCheck.CHECK_TIMEOUT_MS;

        // Judged before the spawn, so a window the wait below would refuse
        // never leaves a check process running unwatched.
        if (Number.isSafeInteger(timeoutMs) === false || timeoutMs < 0 || timeoutMs > PromiseSettlement.MAX_WINDOW_MS)
        {
            throw new RangeError(
                `timeoutMs must be a whole number of milliseconds from 0 to ${PromiseSettlement.MAX_WINDOW_MS}, got ${timeoutMs}.`
            );
        }

        const captureOffsetBeforeSpawn = this.captureLog.sizeNow();
        const checkProcess = this.spawnCheck(options.entry, options.startOptions);

        if (await PromiseSettlement.settledWithin(checkProcess.exited, timeoutMs) === false)
        {
            checkProcess.kill("SIGKILL");
            await PromiseSettlement.settledWithin(checkProcess.exited, ProcessTerminator.FORCED_KILL_WAIT_MS);

            return {
                outcome: "timed-out",
                waitedMs: timeoutMs,
                captureTail: this.captureLog.tailFrom(captureOffsetBeforeSpawn),
                capturePath: this.captureLog.path,
            };
        }

        if (checkProcess.exitCode === 0)
        {
            return { outcome: "can-start" };
        }

        return {
            outcome: "cannot-start",
            ending: QueueStartCheck.endingOf(checkProcess),
            captureTail: this.captureLog.tailFrom(captureOffsetBeforeSpawn),
            capturePath: this.captureLog.path,
        };
    }

    private static endingOf(checkProcess: Bun.Subprocess): QueueStartCheckEnding
    {
        if (checkProcess.exitCode !== null)
        {
            return { kind: "exited", exitCode: checkProcess.exitCode };
        }

        if (checkProcess.signalCode !== null)
        {
            return { kind: "signalled", signal: ExitSignalName.of(checkProcess.signalCode) };
        }

        return { kind: "unknown" };
    }

    private spawnCheck(entry: ResolvedEntry, startOptions: QueueStartOptions): Bun.Subprocess
    {
        const captureFileDescriptor = this.captureLog.openForAppend();

        try
        {
            return Bun.spawn([
                process.execPath,
                entry.absolutePath,
                "queue:work",
                "--check",
                "--no-ansi",
                ...QueueSupervisor.workerFlagsOf(startOptions),
            ], {
                cwd: this.basePath,
                stdin: "ignore",
                stdout: captureFileDescriptor,
                stderr: captureFileDescriptor,
            });
        }
        finally
        {
            // The child duplicates the fd as it is spawned, so the parent's
            // own copy is closed on every path.
            closeSync(captureFileDescriptor);
        }
    }
}
