import { Job } from "#voltis/modules/Application/Job";
import { Duration } from "#voltis/modules/DateTime/Duration";
import type { SessionManager } from "#voltis/modules/Session/SessionManager";

/**
 * One of the framework's own jobs: it deletes the sessions past their
 * absolute deadline or unused for longer than `session.idleTimeout`. The
 * Session module schedules it hourly, once, on the queue connection
 * `session.prune.queueConnection` names when that connection has the
 * database driver, so however many workers serve it, one of them prunes
 * each hour. `bun voltis session:prune` runs the same prune by hand.
 *
 * An expired session never loads whether or not it has been pruned, so a
 * prune only frees space. It gets one attempt: the next run deletes what
 * a failed or interrupted one left. It stops between chunks once its
 * attempt is told to stop, and does nothing when sessions have been
 * turned off since it was queued.
 */
export class PruneExpiredSessionsJob extends Job
{
    public static override readonly displayName: string = "PruneExpiredSessionsJob";

    public static override readonly maxAttempts: number = 1;

    /** Long enough for a large backlog, in chunks; what one run leaves, the next deletes. */
    public static override readonly timeout: Duration = Duration.ofMinutes(10);

    public constructor(private readonly sessions: SessionManager)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        if (this.sessions.isEnabled === false)
        {
            return;
        }

        await this.sessions.pruneExpired(() => this.context.signal.aborted);
    }
}
