import { Command } from "@voltis/modules/Console/Command";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { MailManager } from "@voltis/modules/Mail/MailManager";

/**
 * Implements `voltis mail:prune`: deletes the rows of the mail history
 * recorded longer ago than `mail.history.retention`, the same prune the
 * framework schedules hourly on a database queue connection. It is for an
 * app whose queue cannot run that schedule, run by hand or by cron. It
 * runs whether or not the history is on.
 */
export class MailPruneCommand extends Command
{
    public static override readonly displayName: string = "MailPruneCommand";

    public static readonly signature = defineSignature("mail:prune");

    public static readonly description = "Delete old rows of the mail history.";

    public async handle(): Promise<number>
    {
        const application = this.context.application;

        if (application === null)
        {
            this.fail("mail:prune needs a booted Voltis application — run it from inside a Voltis project directory.");
        }

        const mail = await application.container.resolve(MailManager);
        const prunedCount = await mail.pruneHistory();

        if (prunedCount === 0)
        {
            this.io.comment("There were no old rows of the mail history to delete.");
        }
        else
        {
            this.io.success(`Deleted ${prunedCount} old row(s) of the mail history.`);
        }

        return ExitCode.Success;
    }
}
