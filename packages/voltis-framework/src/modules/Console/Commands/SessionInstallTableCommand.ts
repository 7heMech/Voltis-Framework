import { Command } from "@voltis/modules/Console/Command";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import type { Input } from "@voltis/modules/Console/Input/Input";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { SessionManager } from "@voltis/modules/Session/SessionManager";

/**
 * Implements `voltis session:install-table`: creates the table sessions
 * are stored in, or shows the SQL. It needs the booted app for
 * `config/session.ts` and `config/database.ts`, it can run again safely,
 * and it runs whether or not sessions are on.
 */
export class SessionInstallTableCommand extends Command
{
    public static override readonly displayName: string = "SessionInstallTableCommand";

    public static readonly signature = defineSignature("session:install-table")
        .flag("print", {
            description: "Show the SQL instead of running it"
        });

    public static readonly description = "Create the table sessions are stored in.";

    public async handle(input: Input<typeof SessionInstallTableCommand.signature>): Promise<number>
    {
        const application = this.context.application;

        if (application === null)
        {
            this.fail(
                "session:install-table needs a booted Voltis application — run it from inside a Voltis project directory."
            );
        }

        const sessions = await application.container.resolve(SessionManager);
        const installer = await sessions.tableInstaller();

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
            this.io.success(`Created the session table '${safeTableName}'.`);
        }
        else
        {
            this.io.comment(`The session table '${safeTableName}' is already installed.`);
        }

        return ExitCode.Success;
    }
}
