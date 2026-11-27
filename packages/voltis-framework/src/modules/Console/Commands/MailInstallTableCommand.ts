import { Command } from "@voltis/modules/Console/Command";
import type { Input } from "@voltis/modules/Console/Input/Input";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { MailManager } from "@voltis/modules/Mail/MailManager";

/**
 * Implements `voltis mail:install-table`: creates the table the mail
 * history is kept in, or shows the SQL. It needs the booted app for
 * `config/mail.ts` and `config/database.ts`, it can run again safely,
 * and it runs whether or not the history is on.
 */
export class MailInstallTableCommand extends Command
{
    public static override readonly displayName: string = "MailInstallTableCommand";

    public static readonly signature = defineSignature("mail:install-table")
        .flag("print", {
            description: "Show the SQL instead of running it"
        });

    public static readonly description = "Create the table the mail history is kept in.";

    public async handle(input: Input<typeof MailInstallTableCommand.signature>): Promise<number>
    {
        const application = this.context.application;

        if (application === null)
        {
            this.fail(
                "mail:install-table needs a booted Voltis application — run it from inside a Voltis project directory."
            );
        }

        const mail = await application.container.resolve(MailManager);
        const installer = await mail.historyTableInstaller();

        if (input.option("print"))
        {
            for (const sqlLine of installer.schemaSql().split("\n"))
            {
                this.io.line(this.io.sanitise(sqlLine));
            }

            return ExitCode.Success;
        }

        const report = await installer.install();
        const safeTableName = this.io.sanitise(`${report.schemaName}.${report.tableName}`);

        if (report.outcome === "created")
        {
            this.io.success(`Created the mail history table '${safeTableName}'.`);
        }
        else
        {
            this.io.comment(`The mail history table '${safeTableName}' is already installed.`);
        }

        return ExitCode.Success;
    }
}
