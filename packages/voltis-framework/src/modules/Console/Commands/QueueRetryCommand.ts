import { Command } from "@voltis/modules/Console/Command";
import type { Input } from "@voltis/modules/Console/Input/Input";
import { QueueHistoryCommand } from "@voltis/modules/Console/QueueControl/QueueHistoryCommand";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";

/**
 * Implements `voltis queue:retry`: puts failed jobs back to wait for a
 * worker, as new, by id or `--all`. A job keeps its id and the time it was
 * first queued.
 *
 * A `runOnce` job may already have done its work, so putting one back could
 * do it twice: it stays where it is unless `--force` is passed, and still
 * runs at most once from there. `--all` leaves those jobs and says how many,
 * unless `--force` is passed too.
 */
export class QueueRetryCommand extends QueueHistoryCommand
{
    public static override readonly displayName: string = "QueueRetryCommand";

    public static readonly signature = defineSignature("queue:retry")
        .array("ids", {
            optional: true,
            description: "The ids of the failed jobs to retry",
        })
        .option("connection", {
            description: "The queue connection to retry on, from config/queue.ts (default: the default connection)",
        })
        .flag("all", {
            description: "Retry every failed job",
        })
        .flag("force", {
            description: "Retry runOnce jobs too, though each may already have done its work",
        });

    public static readonly description = "Put failed jobs back on their queues, to run again.";

    public async handle(input: Input<typeof QueueRetryCommand.signature>): Promise<number>
    {
        const ids = input.argument("ids");
        const retriesAll = input.option("all");
        const isForced = input.option("force");
        const namesJobs = ids.length > 0;

        if (retriesAll && namesJobs)
        {
            this.fail("Pass either the ids of the jobs to retry or --all, not both.", Command.INVALID);
        }

        if (retriesAll === false && namesJobs === false)
        {
            this.fail("Name the ids of the failed jobs to retry, or pass --all to retry every one.", Command.INVALID);
        }

        const { connectionName, history } = await this.openHistory("queue:retry", input.option("connection"));
        const report = await history.retry(retriesAll ? "all" : ids, { force: isForced });
        const safeConnectionName = this.io.sanitise(connectionName);

        if (report.retried > 0)
        {
            this.io.success(`Put ${report.retried} failed job(s) back on their queues on '${safeConnectionName}'.`);
        }
        else if (report.skippedRunOnce === 0 && report.notFound.length === 0)
        {
            this.io.comment(`Queue connection '${safeConnectionName}' has no failed jobs to retry.`);
        }

        if (report.skippedRunOnce > 0)
        {
            this.io.warn(
                `Left ${report.skippedRunOnce} runOnce job(s) where they are: each may already have done its work, ` +
                "so retrying it could do that work twice. Pass --force to retry them anyway; each still runs at " +
                "most once from there."
            );
        }

        if (report.notFound.length > 0)
        {
            this.io.warn(`No failed job has the id(s): ${this.io.sanitise(report.notFound.join(", "))}.`);
        }

        // Named jobs that were not all retried are a request not met. With
        // --all, leaving runOnce jobs is what was asked, so it succeeds.
        const isRequestUnmet = retriesAll === false && (report.skippedRunOnce > 0 || report.notFound.length > 0);

        return isRequestUnmet ? ExitCode.Failure : ExitCode.Success;
    }
}
