import { Command } from "#voltis/modules/Console/Command";
import type { Input } from "#voltis/modules/Console/Input/Input";
import { QueueHistoryCommand } from "#voltis/modules/Console/QueueControl/QueueHistoryCommand";
import { DidYouMean } from "#voltis/modules/Console/Rendering/DidYouMean";
import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";
import { ExitCode } from "#voltis/modules/Console/Types/ExitCode";
import type { DatabaseJobHistory } from "#voltis/modules/Queue/History/DatabaseJobHistory";
import { QualifiedJobName } from "#voltis/modules/Queue/History/QualifiedJobName";
import type { FailedJobNameCount } from "#voltis/modules/Queue/Types/FailedJobRow";

/**
 * Implements `voltis queue:retry`: puts failed jobs back to wait for a
 * worker, as new, by id, by class (`--job`) or `--all`. A job keeps its id
 * and the time it was first queued.
 *
 * `--job` names a class by its module and its name, as in
 * `Orders:SendOrderReceiptJob` (see `QualifiedJobName`), and retries every
 * failed job of it. A name no failed job has retries nothing and exits 1,
 * listing the names that do have failed jobs.
 *
 * A `runOnce` job may already have done its work, so putting one back could
 * do it twice: it stays where it is unless `--force` is passed, and still
 * runs at most once from there. `--all` and `--job` leave those jobs and
 * say how many, unless `--force` is passed too.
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
        .option("job", {
            description: "Retry every failed job of one class, named <Module>:<ClassName>",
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
        const jobName = input.option("job");
        const isForced = input.option("force");

        this.requireOneSelection(ids.length > 0, retriesAll, jobName !== undefined);

        if (jobName !== undefined)
        {
            this.requireWellFormedJobName(jobName);
        }

        const { connectionName, history } = await this.openHistory("queue:retry", input.option("connection"));
        const safeConnectionName = this.io.sanitise(connectionName);

        if (jobName !== undefined)
        {
            return await this.retryJobsNamed(history, jobName, safeConnectionName, isForced);
        }

        const report = await history.retry(retriesAll ? "all" : ids, { force: isForced });

        if (report.retried > 0)
        {
            this.io.success(`Put ${report.retried} failed job(s) back on their queues on '${safeConnectionName}'.`);
        }
        else if (report.skippedRunOnce === 0 && report.notFound.length === 0)
        {
            this.io.comment(`Queue connection '${safeConnectionName}' has no failed jobs to retry.`);
        }

        this.warnOfRunOnceJobsLeft(report.skippedRunOnce);

        if (report.notFound.length > 0)
        {
            this.io.warn(`No failed job has the id(s): ${this.io.sanitise(report.notFound.join(", "))}.`);
        }

        // Named jobs that were not all retried are a request not met. With
        // --all, leaving runOnce jobs is what was asked, so it succeeds.
        const isRequestUnmet = retriesAll === false && (report.skippedRunOnce > 0 || report.notFound.length > 0);

        return isRequestUnmet ? ExitCode.Failure : ExitCode.Success;
    }

    /** Refuses a call that names its jobs in no way, or in more than one. */
    private requireOneSelection(namesIds: boolean, retriesAll: boolean, namesJobClass: boolean): void
    {
        const selectionCount = [namesIds, retriesAll, namesJobClass].filter((isChosen) => isChosen).length;

        if (selectionCount > 1)
        {
            this.fail("Pass only one of these: the ids of the jobs to retry, --job, or --all.", Command.INVALID);
        }

        if (selectionCount === 0)
        {
            this.fail(
                "Name the ids of the failed jobs to retry, pass --job=<Module>:<ClassName> to retry every failed job " +
                "of one class, or pass --all to retry every one.",
                Command.INVALID
            );
        }
    }

    /** Refuses a `--job` value that is not a module and a class name around one colon. */
    private requireWellFormedJobName(jobName: string): void
    {
        if (QualifiedJobName.isWellFormed(jobName))
        {
            return;
        }

        const whatIsWrong = QualifiedJobName.isClassNameAlone(jobName) ? "names no module" : "is not in that form";

        this.fail(
            "--job takes a job's module and its class name, as in --job=Orders:SendOrderReceiptJob. " +
            `'${this.io.sanitise(jobName)}' ${whatIsWrong}.`,
            Command.INVALID
        );
    }

    /**
     * Retries every failed job of the class `jobName` names. Leaving its
     * `runOnce` jobs is what `--job` asks without `--force`, as with
     * `--all`, so that succeeds. A name no failed job has is a request not
     * met.
     */
    private async retryJobsNamed(
        history: DatabaseJobHistory,
        jobName: string,
        safeConnectionName: string,
        isForced: boolean
    ): Promise<number>
    {
        const report = await history.retryJobsNamed(jobName, { force: isForced });
        const safeJobName = this.io.sanitise(jobName);

        if (report.outcome === "not-found")
        {
            this.reportNoFailedJobNamed(jobName, safeConnectionName, report.failedJobNames, report.unnameableJobs);

            return ExitCode.Failure;
        }

        if (report.retried > 0)
        {
            this.io.success(
                `Put ${report.retried} failed job(s) of '${safeJobName}' back on their queues on '${safeConnectionName}'.`
            );
        }
        else if (report.skippedRunOnce === 0)
        {
            // The class had failed jobs when its keys were read, and none
            // when they were moved: another retry took them in between.
            this.io.comment(`Queue connection '${safeConnectionName}' has no failed jobs of '${safeJobName}' left to retry.`);
        }

        this.warnOfRunOnceJobsLeft(report.skippedRunOnce);

        return ExitCode.Success;
    }

    /**
     * Says that no failed job has the class `jobName` names, suggests the
     * names close to it, in case it was mistyped, and lists the names that
     * do have failed jobs. Every name comes from a row or from the command
     * line, so each is sanitised.
     */
    private reportNoFailedJobNamed(
        jobName: string,
        safeConnectionName: string,
        failedJobNames: readonly FailedJobNameCount[],
        unnameableJobs: number
    ): void
    {
        const noneHasTheClass =
            `No failed job on queue connection '${safeConnectionName}' has the class '${this.io.sanitise(jobName)}'`;

        if (failedJobNames.length === 0 && unnameableJobs === 0)
        {
            this.io.warn(`${noneHasTheClass}: the connection has no failed jobs.`);

            return;
        }

        const closeNames = DidYouMean.suggest(jobName, failedJobNames.map((failedJobName) => failedJobName.name));
        const suggestion = closeNames.length === 0 ? "" : ` Did you mean ${this.io.sanitise(closeNames.join(" or "))}?`;

        this.io.warn(`${noneHasTheClass}.${suggestion}`);

        if (failedJobNames.length > 0)
        {
            const listedNames = failedJobNames
                .map((failedJobName) =>
                {
                    return `${this.io.sanitise(failedJobName.name)} (${failedJobName.failedJobs} ` +
                        `${failedJobName.failedJobs === 1 ? "job" : "jobs"})`;
                })
                .join(", ");

            this.io.warn(`The failed jobs on '${safeConnectionName}' are of: ${listedNames}.`);
        }

        if (unnameableJobs > 0)
        {
            this.io.warn(
                `${unnameableJobs} more failed job(s) there have a class --job cannot name, such as one declared ` +
                "outside modules/ and shared/. Retry those by id."
            );
        }
    }

    private warnOfRunOnceJobsLeft(skippedRunOnce: number): void
    {
        if (skippedRunOnce === 0)
        {
            return;
        }

        this.io.warn(
            `Left ${skippedRunOnce} runOnce job(s) where they are: each may already have done its work, ` +
            "so retrying it could do that work twice. Pass --force to retry them anyway; each still runs at " +
            "most once from there."
        );
    }
}
