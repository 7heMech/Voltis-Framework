import { Job } from "@voltis/modules/Application/Job";
import { AuthPruneOutcome } from "@voltis/modules/Auth/Enums/AuthPruneOutcome";
import type { AuthTokenPruner } from "@voltis/modules/Auth/Internal/AuthTokenPruner";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { log } from "@voltis/modules/Logging/Helpers/log";

/**
 * One of the framework's own jobs: it deletes the reset links, magic
 * links and verification codes that have expired, and the changes of
 * email address that waited `auth.emailChange.pendingExpiry` without
 * being confirmed. The Auth module schedules it hourly, once, on the
 * queue connection `auth.prune.queueConnection` names, or on the default
 * connection of `config/queue.ts` when that setting is `null`, provided
 * the connection has the database driver, so however many workers serve
 * it, one of them prunes each hour. On a connection with any other
 * driver it is not scheduled. `bun voltis auth:prune` runs the same
 * prune by hand.
 *
 * It goes on the framework's own queue, which every worker serves. It
 * gets one attempt: the next run deletes what a failed or interrupted
 * one left. It does nothing in an app that never called
 * `Auth.configure()`, and a table that does not exist is logged as a
 * warning and does not fail it.
 */
export class PruneAuthTokensJob extends Job
{
    public static override readonly displayName: string = "PruneAuthTokensJob";

    public static override readonly maxAttempts: number = 1;

    /** Long enough for a large backlog; what one run leaves, the next deletes. */
    public static override readonly timeout: Duration = Duration.ofMinutes(10);

    public constructor(private readonly pruner: AuthTokenPruner)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        const pruneReport = await this.pruner.prune();

        if (pruneReport.outcome === AuthPruneOutcome.TablesMissing)
        {
            log().channel("Auth").warn(
                "The hourly prune of expired auth links and codes deleted nothing, because a table it reads does not " +
                "exist. Create auth's tables with 'bun voltis auth:install-tables'.",
                { table: pruneReport.missingTableName }
            );
        }
    }
}
