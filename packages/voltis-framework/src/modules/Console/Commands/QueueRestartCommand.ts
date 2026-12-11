import type { Input } from "#voltis/modules/Console/Input/Input";
import { DetachedQueueStopper } from "#voltis/modules/Console/QueueControl/DetachedQueueStopper";
import { QueueLaunchCommand } from "#voltis/modules/Console/QueueControl/QueueLaunchCommand";
import { QueueLaunchReportRenderer } from "#voltis/modules/Console/QueueControl/QueueLaunchReportRenderer";
import { QueueStartCheck } from "#voltis/modules/Console/QueueControl/QueueStartCheck";
import { QueueStopReportRenderer } from "#voltis/modules/Console/QueueControl/QueueStopReportRenderer";
import { EntryResolver, type ResolvedEntry } from "#voltis/modules/Console/ServerControl/EntryResolver";
import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";
import { QueuePidFile } from "#voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "#voltis/modules/Queue/Supervisor/QueueStatusFile";
import type { QueueStatusFileReading } from "#voltis/modules/Queue/Supervisor/Types/QueueStatusFileReading";
import type { QueueStatusSnapshot } from "#voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";
import { ProcessSignaller } from "#voltis/modules/Server/Instance/ProcessSignaller";

/**
 * Implements `voltis queue:restart`: stop the running queue workers, then
 * start them again, as after a deploy. A restart starts what was running:
 * the worker count, connection, queues, recycle limits and entry the
 * running supervisor recorded, each one replaced by any option given here.
 * With nothing running, it starts fresh from the options given.
 *
 * Composes the stop and start engines directly rather than invoking the
 * sibling commands, so it owns one coherent narrative. Every option and
 * the entry file are judged BEFORE the stop half, so a restart never stops
 * running workers and then refuses an option, and a stop that cannot
 * confirm every worker gone aborts the restart.
 *
 * This command boots no app, so it cannot read `config/queue.ts` itself.
 * While workers are running, it first runs `queue:work --check` from the
 * new entry with the new options (`QueueStartCheck`), which boots the app
 * and checks a worker could start: a connection that does not exist, a sync
 * connection, missing tables or an entry that no longer boots stop the
 * restart before anything is stopped, so the running workers keep taking
 * jobs. A worker can still fail as it starts for a reason the check could
 * not see, which fails the start after the stop.
 */
export class QueueRestartCommand extends QueueLaunchCommand
{
    public static override readonly displayName: string = "QueueRestartCommand";

    public static readonly signature = defineSignature("queue:restart")
        .option("workers", { description: "How many queue workers to keep running (default: as before, else 1)" })
        .option("connection", { description: "The queue connection the workers take jobs from (default: as before)" })
        .option("queue", { description: "The queues the workers take jobs from, as a comma list in priority order (default: as before)" })
        .option("max-jobs", { description: "Recycle each worker once it has taken this many jobs from its queues (default: as before)" })
        .option("max-seconds", { description: "Recycle each worker once it has run this many seconds (default: as before)" })
        .option("entry", { description: "Entry file to run, relative to the app root (default: as before, else main.ts)." })
        .flag("dist", { description: "Run the compiled bundle at dist/main.compiled.js instead of main.ts." })
        .option("timeout", {
            description: "Maximum milliseconds to wait for the supervisor to stop its workers, and then for any worker " +
                "left behind to stop, before escalating to SIGKILL.",
        });

    public static readonly description = "Restart the queue workers — stop the running ones, then start them again.";

    public static override readonly runsInRequestScope: boolean = false;

    public async handle(input: Input<typeof QueueRestartCommand.signature>): Promise<number>
    {
        await this.assertVoltisAppRoot();

        const statusReading = new QueueStatusFile(this.context.basePath).read();
        const runningSnapshot = statusReading.outcome === "read" ? statusReading.snapshot : null;
        const startOptions = this.readStartOptions({
            workers: input.option("workers"),
            connection: input.option("connection"),
            queue: input.option("queue"),
            maxJobs: input.option("max-jobs"),
            maxSeconds: input.option("max-seconds"),
        }, runningSnapshot?.startOptions ?? null);
        const distRequested = input.option("dist");
        const entry = this.resolveRestartEntry(input.option("entry") ?? null, distRequested, runningSnapshot);
        const timeoutOverrideMs = this.parseTimeoutOption(input.option("timeout"));

        if (EntryResolver.isRunnableFile(entry.absolutePath) === false)
        {
            return new QueueLaunchReportRenderer(this.io).render(
                { outcome: "entry-missing", attemptedPath: entry.absolutePath },
                distRequested
            );
        }

        if (this.workersMayBeRunning(statusReading))
        {
            this.io.info("Checking that the new queue workers can start, before the running ones are stopped...");

            const checkReport = await new QueueStartCheck({ basePath: this.context.basePath })
                .check({ entry: entry, startOptions: startOptions });

            if (checkReport.outcome !== "can-start")
            {
                return new QueueLaunchReportRenderer(this.io).renderStartCheckFailure(checkReport);
            }
        }

        const stopReport = await new DetachedQueueStopper({ basePath: this.context.basePath }).stop({
            ...(timeoutOverrideMs !== undefined ? { timeoutOverrideMs: timeoutOverrideMs } : {}),
        });

        new QueueStopReportRenderer(this.io).render(stopReport);

        if (DetachedQueueStopper.isFullyStopped(stopReport) === false)
        {
            this.fail("Restart aborted: the running queue workers could not all be confirmed stopped, so none were started.");
        }

        return await this.launchWorkers(entry, startOptions, distRequested);
    }

    /**
     * Whether there may be workers a failed start would leave the queue
     * without: a status file, whether or not it can be read, or a
     * supervisor lock naming a live process. With neither, a restart is a
     * start, which stops nothing, so there is nothing to check first.
     */
    private workersMayBeRunning(statusReading: QueueStatusFileReading): boolean
    {
        const supervisorPid = new QueuePidFile(this.context.basePath).read();

        return statusReading.outcome !== "missing" || (supervisorPid !== null && new ProcessSignaller().isAlive(supervisorPid));
    }

    /**
     * `--entry` or `--dist` when given; otherwise the entry the running
     * supervisor recorded, so a restart runs what was running; otherwise
     * `main.ts`.
     */
    private resolveRestartEntry(
        explicitEntryPath: string | null,
        distRequested: boolean,
        runningSnapshot: QueueStatusSnapshot | null
    ): ResolvedEntry
    {
        if (explicitEntryPath !== null || distRequested || runningSnapshot === null)
        {
            return this.resolveEntry(explicitEntryPath, distRequested);
        }

        return this.resolveEntry(runningSnapshot.entry, false);
    }
}
