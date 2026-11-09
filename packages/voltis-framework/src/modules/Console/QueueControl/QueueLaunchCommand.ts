import { Command } from "@voltis/modules/Console/Command";
import { DetachedQueueLauncher } from "@voltis/modules/Console/QueueControl/DetachedQueueLauncher";
import { QueueLaunchReportRenderer } from "@voltis/modules/Console/QueueControl/QueueLaunchReportRenderer";
import { QueueWorkerOptionParser } from "@voltis/modules/Console/QueueControl/QueueWorkerOptionParser";
import { DetachedControlCommand } from "@voltis/modules/Console/ServerControl/DetachedControlCommand";
import type { ResolvedEntry } from "@voltis/modules/Console/ServerControl/EntryResolver";
import type { QueueStartOptions } from "@voltis/modules/Queue/Supervisor/Types/QueueStartOptions";

/** The start options as typed on the command line, each `undefined` when not given. */
export type RawQueueStartOptions = {
    readonly workers: string | undefined;
    readonly connection: string | undefined;
    readonly queue: string | undefined;
    readonly maxJobs: string | undefined;
    readonly maxSeconds: string | undefined;
};

/**
 * Shared base for `queue:start` and `queue:restart`: reading the options a
 * start takes, by the same rules `queue:work` applies to them, and running
 * the start itself. Purely an implementation-sharing base: it declares no
 * signature and is never registered.
 */
export abstract class QueueLaunchCommand extends DetachedControlCommand
{
    public static override readonly displayName: string = "QueueLaunchCommand";

    /**
     * The options for this start: each one given on the command line, else
     * the one `fallback` holds (the running workers', for a restart), else
     * its default. Every value is judged again, since a fallback read from
     * the status file is user-writable state.
     */
    protected readStartOptions(raw: RawQueueStartOptions, fallback: QueueStartOptions | null): QueueStartOptions
    {
        const options = new QueueWorkerOptionParser(
            (message) => this.fail(message, Command.INVALID),
            (text) => this.io.sanitise(text)
        );
        const rawQueues = raw.queue ?? fallback?.queues ?? undefined;
        const selection = options.queueSelection(rawQueues);
        const connection = raw.connection ?? fallback?.connection ?? null;

        if (connection !== null && connection.trim() === "")
        {
            this.fail("--connection must name a queue connection from config/queue.ts.", Command.INVALID);
        }

        return {
            workers: options.positiveWholeNumber("workers", raw.workers ?? QueueLaunchCommand.textOf(fallback?.workers)) ?? 1,
            connection: connection,
            queues: selection.kind === "named" ? selection.queues.join(",") : null,
            maxJobs: options.positiveWholeNumber("max-jobs", raw.maxJobs ?? QueueLaunchCommand.textOf(fallback?.maxJobs)),
            maxSeconds: options.maxSeconds(raw.maxSeconds ?? QueueLaunchCommand.textOf(fallback?.maxSeconds)),
        };
    }

    /** Starts the supervisor and its workers, and renders how that went. */
    protected async launchWorkers(entry: ResolvedEntry, startOptions: QueueStartOptions, distRequested: boolean): Promise<number>
    {
        this.io.info(
            `Starting ${startOptions.workers} queue worker(s) from '${this.io.sanitise(entry.relativePath)}'...`
        );

        const launchReport = await new DetachedQueueLauncher({ basePath: this.context.basePath })
            .launch({ entry: entry, startOptions: startOptions });

        return new QueueLaunchReportRenderer(this.io).render(launchReport, distRequested);
    }

    /** A recorded number as the text it would have been typed as, so it is judged by the same rule. */
    private static textOf(value: number | null | undefined): string | undefined
    {
        return value === null || value === undefined ? undefined : String(value);
    }
}
