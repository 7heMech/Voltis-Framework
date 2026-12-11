import { Command } from "#voltis/modules/Console/Command";
import type { Input } from "#voltis/modules/Console/Input/Input";
import { QueueHistoryCommand } from "#voltis/modules/Console/QueueControl/QueueHistoryCommand";
import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";
import { ExitCode } from "#voltis/modules/Console/Types/ExitCode";
import { JobFailureKind } from "#voltis/modules/Queue/Enums/JobFailureKind";
import type { FailedJobRow } from "#voltis/modules/Queue/Types/FailedJobRow";

/**
 * Implements `voltis queue:failed`: lists a database queue connection's
 * failed jobs, newest first. A job whose outcome is unknown was lost with
 * its worker after it may have started, so it may have done its work;
 * `--unknown` lists only those.
 */
export class QueueFailedCommand extends QueueHistoryCommand
{
    public static override readonly displayName: string = "QueueFailedCommand";

    /** How many failed jobs are listed when `--limit` is not given. */
    public static readonly DEFAULT_LIMIT: number = 50;

    /** The most of an error message one row shows. */
    private static readonly ERROR_PREVIEW_LENGTH: number = 120;

    /** A run of line breaks and tabs, which a row shows as one space, so the words either side stay apart. */
    private static readonly LINE_LAYOUT_RUN_PATTERN: RegExp = /[\r\n\t]+/gu;

    public static readonly signature = defineSignature("queue:failed")
        .option("connection", {
            description: "The queue connection to read, from config/queue.ts (default: the default connection)",
        })
        .flag("unknown", {
            description: "List only jobs whose outcome is unknown: their worker was lost after they may have started",
        })
        .option("limit", {
            description: "The most jobs to list (default: 50)",
        });

    public static readonly description = "List a queue connection's failed jobs.";

    public async handle(input: Input<typeof QueueFailedCommand.signature>): Promise<number>
    {
        const limit = this.parseLimit(input.option("limit"));
        const { connectionName, history } = await this.openHistory("queue:failed", input.option("connection"));
        const onlyOutcomeUnknown = input.option("unknown");
        const { jobs: failedJobs, hasMore } = await history.failedJobs({ onlyOutcomeUnknown: onlyOutcomeUnknown, limit: limit });
        const safeConnectionName = this.io.sanitise(connectionName);

        if (failedJobs.length === 0)
        {
            this.io.comment(onlyOutcomeUnknown
                ? `No failed job on queue connection '${safeConnectionName}' has an unknown outcome.`
                : `Queue connection '${safeConnectionName}' has no failed jobs.`);

            return ExitCode.Success;
        }

        this.io.table(
            ["ID", "Job", "Queue", "Attempts", "Outcome", "Failed at", "Error"],
            failedJobs.map((failedJob) => this.rowOf(failedJob))
        );

        if (hasMore)
        {
            this.io.comment(`Showing the newest ${limit}. Pass --limit to see more.`);
        }

        if (failedJobs.some((failedJob) => failedJob.failureKind === JobFailureKind.OutcomeUnknown))
        {
            this.io.comment(
                "An unknown outcome means the job's worker was lost after the job may have started, so it may " +
                "have done its work. Check before retrying one with queue:retry."
            );
        }

        return ExitCode.Success;
    }

    private rowOf(failedJob: FailedJobRow): readonly string[]
    {
        const outcome = failedJob.failureKind === JobFailureKind.OutcomeUnknown ? "unknown" : "failed";
        // A row is one line, so each run of line breaks and tabs in the error
        // is shown as one space, before the sanitising below removes the
        // other control characters; removing them outright would join
        // `first\nsecond` into `firstsecond`. Cut by code point, so the cut
        // never splits a character in two.
        const errorText = `${failedJob.errorClass}: ${failedJob.errorMessage}`
            .replace(QueueFailedCommand.LINE_LAYOUT_RUN_PATTERN, " ");
        const errorCharacters = Array.from(errorText);
        const errorPreview = errorCharacters.length > QueueFailedCommand.ERROR_PREVIEW_LENGTH
            ? `${errorCharacters.slice(0, QueueFailedCommand.ERROR_PREVIEW_LENGTH).join("")}…`
            : errorCharacters.join("");

        return [
            this.io.sanitise(failedJob.id),
            this.describeJob(failedJob.job, failedJob.kind),
            this.io.sanitise(failedJob.queue),
            failedJob.runOnce ? `${failedJob.attempts} (runs once)` : String(failedJob.attempts),
            outcome,
            // A time no date can hold reached the row only by hand.
            failedJob.failedAt === null ? "unreadable" : failedJob.failedAt.toIso({ precision: "seconds" }),
            this.io.sanitise(errorPreview),
        ];
    }

    private parseLimit(rawLimit: string | undefined): number
    {
        if (rawLimit === undefined)
        {
            return QueueFailedCommand.DEFAULT_LIMIT;
        }

        const parsedLimit = /^[1-9]\d*$/u.test(rawLimit) ? Number(rawLimit) : Number.NaN;

        if (Number.isSafeInteger(parsedLimit) === false)
        {
            this.fail(`--limit must be a whole number of at least 1, got '${this.io.sanitise(rawLimit)}'.`, Command.INVALID);
        }

        return parsedLimit;
    }
}
