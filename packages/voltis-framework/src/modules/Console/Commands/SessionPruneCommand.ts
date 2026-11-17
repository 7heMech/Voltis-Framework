import { Command } from "@voltis/modules/Console/Command";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { SessionManager } from "@voltis/modules/Session/SessionManager";

/**
 * Implements `voltis session:prune`: deletes the sessions past their
 * absolute deadline or unused for longer than `session.idleTimeout`, the
 * same prune the framework schedules hourly on a database queue
 * connection. It is for an app whose queue cannot run that schedule, run
 * by hand or by cron. It runs whether or not sessions are on.
 */
export class SessionPruneCommand extends Command
{
    public static override readonly displayName: string = "SessionPruneCommand";

    public static readonly signature = defineSignature("session:prune");

    public static readonly description = "Delete expired sessions.";

    public async handle(): Promise<number>
    {
        const application = this.context.application;

        if (application === null)
        {
            this.fail("session:prune needs a booted Voltis application — run it from inside a Voltis project directory.");
        }

        const sessions = await application.container.resolve(SessionManager);
        const prunedCount = await sessions.pruneExpired();

        if (prunedCount === 0)
        {
            this.io.comment("There were no expired sessions to delete.");
        }
        else
        {
            this.io.success(`Deleted ${prunedCount} expired session(s).`);
        }

        return ExitCode.Success;
    }
}
