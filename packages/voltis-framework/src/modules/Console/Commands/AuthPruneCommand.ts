import { AuthPruneOutcome } from "@voltis/modules/Auth/Enums/AuthPruneOutcome";
import { AuthTokenPruner } from "@voltis/modules/Auth/Internal/AuthTokenPruner";
import { Command } from "@voltis/modules/Console/Command";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";

/**
 * Implements `voltis auth:prune`: deletes the reset links, magic links
 * and verification codes that have expired, and the changes of email
 * address that waited `auth.emailChange.pendingExpiry` unconfirmed,
 * the same prune the framework schedules hourly on a database queue
 * connection. It is for
 * an app whose queue cannot run that schedule, run by hand or by cron.
 */
export class AuthPruneCommand extends Command
{
    public static override readonly displayName: string = "AuthPruneCommand";

    public static readonly signature = defineSignature("auth:prune");

    public static readonly description = "Delete expired reset links, magic links and verification codes, and changes of email address that waited too long.";

    public async handle(): Promise<number>
    {
        const application = this.context.application;

        if (application === null)
        {
            this.fail("auth:prune needs a booted Voltis application — run it from inside a Voltis project directory.");
        }

        // The container only uses this class as a lookup token and never
        // calls `new` on it; the cast bridges the strict variance on the
        // constructor signature.
        const pruner = await application.container.resolve(AuthTokenPruner as unknown as ServiceConstructor<AuthTokenPruner>);
        const pruneReport = await pruner.prune();

        switch (pruneReport.outcome)
        {
            case AuthPruneOutcome.NotConfigured:
                this.io.comment("This app has not called Auth.configure(), so it keeps no auth links or codes to delete.");

                return ExitCode.Success;
            case AuthPruneOutcome.TablesMissing:
                this.fail(
                    `The table '${this.io.sanitise(pruneReport.missingTableName)}' does not exist. ` +
                    "Create auth's tables with 'bun voltis auth:install-tables'."
                );
            case AuthPruneOutcome.Pruned:
            {
                const deletedCount = pruneReport.deletedLinkCount + pruneReport.deletedCodeCount;

                if (deletedCount === 0)
                {
                    this.io.comment("There were no expired auth links, codes or unconfirmed changes of address to delete.");
                }
                else
                {
                    this.io.success(
                        `Deleted ${pruneReport.deletedLinkCount} expired link(s), and ${pruneReport.deletedCodeCount} expired ` +
                        "code(s) and unconfirmed change(s) of address."
                    );
                }

                return ExitCode.Success;
            }
        }
    }
}
