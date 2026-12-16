import { Job } from "#voltis/modules/Application/Job";
import { Duration } from "#voltis/modules/DateTime/Duration";
import type { MailManager } from "#voltis/modules/Mail/MailManager";

/**
 * One of the framework's own jobs: it deletes the rows of the mail
 * history recorded longer ago than `mail.history.retention`. The Mail
 * module schedules it hourly, once, on the queue connection
 * `mail.history.prune.queueConnection` names when that connection has
 * the database driver, so however many workers serve it, one of them
 * prunes each hour. `bun voltis mail:prune` runs the same prune by hand.
 *
 * It goes on the framework's own queue, which every worker serves. It
 * gets one attempt: the next run deletes what a failed or interrupted
 * one left. It stops between chunks once its attempt is told to stop,
 * and does nothing when the history has been turned off since it was
 * queued.
 */
export class PruneMailHistoryJob extends Job
{
    public static override readonly displayName: string = "PruneMailHistoryJob";

    public static override readonly maxAttempts: number = 1;

    /** Long enough for a large backlog, in chunks; what one run leaves, the next deletes. */
    public static override readonly timeout: Duration = Duration.ofMinutes(10);

    public constructor(private readonly mail: MailManager)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        if (this.mail.keepsHistory === false)
        {
            return;
        }

        await this.mail.pruneHistory(() => this.context.signal.aborted);
    }
}
