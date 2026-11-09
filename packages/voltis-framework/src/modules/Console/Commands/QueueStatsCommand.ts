import type { Input } from "@voltis/modules/Console/Input/Input";
import { QueueHistoryCommand } from "@voltis/modules/Console/QueueControl/QueueHistoryCommand";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { JobProtocol } from "@voltis/modules/Job/JobProtocol";
import type { HeldJobRow, QueueSizeRow } from "@voltis/modules/Queue/Types/QueueStatsSnapshot";

/**
 * Implements `voltis queue:stats`: what a database queue connection holds
 * right now, read from its tables. Per queue: how many jobs are ready,
 * delayed, running or held by a lapsed lease, and how long the oldest ready
 * job has waited, the figure that says when more workers are needed. Then
 * the jobs running now and for how long, the jobs whose workers were lost and
 * that no worker has reclaimed yet, and the failed jobs.
 */
export class QueueStatsCommand extends QueueHistoryCommand
{
    public static override readonly displayName: string = "QueueStatsCommand";

    public static readonly signature = defineSignature("queue:stats")
        .option("connection", {
            description: "The queue connection to read, from config/queue.ts (default: the default connection)",
        });

    public static readonly description = "Show what a queue connection holds right now.";

    public async handle(input: Input<typeof QueueStatsCommand.signature>): Promise<number>
    {
        const { connectionName, history } = await this.openHistory("queue:stats", input.option("connection"));
        const snapshot = await history.stats();
        const safeConnectionName = this.io.sanitise(connectionName);

        if (snapshot.queues.length === 0)
        {
            this.io.comment(`Queue connection '${safeConnectionName}' holds no jobs.`);
        }
        else
        {
            this.io.table(
                ["Queue", "Ready", "Delayed", "Running", "Lapsed", "Oldest ready job waiting"],
                snapshot.queues.map((queueSize) => this.queueRowOf(queueSize))
            );
        }

        if (snapshot.running.length > 0)
        {
            this.io.newline();
            this.io.line("Running now:");
            this.io.table(
                ["ID", "Job", "Queue", "Attempts", "Worker", "Running for"],
                snapshot.running.map((heldJob) => this.heldJobRowOf(heldJob))
            );
        }

        if (snapshot.lapsed.length > 0)
        {
            this.io.newline();
            this.io.line("Held by a lapsed lease:");
            this.io.table(
                ["ID", "Job", "Queue", "Attempts", "Last worker", "Held for"],
                snapshot.lapsed.map((heldJob) => this.heldJobRowOf(heldJob))
            );
            this.io.comment(
                "Their workers were lost while running them. The next worker that looks for a job reclaims each " +
                "one, and runs or fails it as its options say."
            );
        }

        this.io.newline();
        this.io.line(
            snapshot.outcomeUnknown > 0
                ? `Failed jobs: ${snapshot.failed + snapshot.outcomeUnknown}, ${snapshot.outcomeUnknown} with an ` +
                    "unknown outcome (see queue:failed --unknown)."
                : `Failed jobs: ${snapshot.failed}.`
        );

        return ExitCode.Success;
    }

    private queueRowOf(queueSize: QueueSizeRow): readonly string[]
    {
        return [
            this.io.sanitise(queueSize.queue),
            String(queueSize.ready),
            String(queueSize.delayed),
            String(queueSize.running),
            String(queueSize.lapsed),
            queueSize.oldestReadyWaitMs === null ? "-" : this.describeSpan(queueSize.oldestReadyWaitMs),
        ];
    }

    private heldJobRowOf(heldJob: HeldJobRow): readonly string[]
    {
        return [
            this.io.sanitise(heldJob.id),
            this.io.sanitise(JobProtocol.jobNameOf(heldJob.job)),
            this.io.sanitise(heldJob.queue),
            String(heldJob.attempts),
            this.io.sanitise(heldJob.workerId),
            this.describeSpan(heldJob.heldForMs),
        ];
    }
}
