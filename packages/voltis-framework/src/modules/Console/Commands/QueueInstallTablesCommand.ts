import { Command } from "@voltis/modules/Console/Command";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import type { Input } from "@voltis/modules/Console/Input/Input";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";

/**
 * Implements `voltis queue:install-tables`: creates the tables a database
 * queue connection keeps its jobs in, or shows the SQL. It needs the booted
 * app for `config/queue.ts` and `config/database.ts`, and it can run again
 * safely.
 */
export class QueueInstallTablesCommand extends Command
{
    public static override readonly displayName: string = "QueueInstallTablesCommand";

    public static readonly signature = defineSignature("queue:install-tables")
        .option("connection", {
            description: "The queue connection to install, from config/queue.ts (default: the default connection)",
        })
        .flag("print", { 
            description: "Show the SQL instead of running it" 
        });

    public static readonly description = "Create the tables a database queue connection keeps its jobs in.";

    public async handle(input: Input<typeof QueueInstallTablesCommand.signature>): Promise<number>
    {
        const application = this.context.application;

        if (application === null)
        {
            this.fail(
                "queue:install-tables needs a booted Voltis application — run it from inside a Voltis project directory."
            );
        }

        const queues = await application.container.resolve(QueueManager);
        const connectionName = input.option("connection") ?? queues.defaultConnection().connectionName;
        const installer = await queues.tableInstallerFor(connectionName);

        if (input.option("print"))
        {
            for (const sqlLine of installer.schemaSql().split("\n"))
            {
                this.io.line(this.io.sanitise(sqlLine));
            }

            return ExitCode.Success;
        }

        const report = await installer.install();
        const safeConnectionName = this.io.sanitise(connectionName);

        if (report.createdTables.length > 0)
        {
            const createdTables = this.io.sanitise(report.createdTables.join(", "));

            this.io.success(`Created on queue connection '${safeConnectionName}': ${createdTables}`);
        }

        if (report.existingTables.length > 0)
        {
            const existingTables = this.io.sanitise(report.existingTables.join(", "));

            this.io.comment(`Already on queue connection '${safeConnectionName}': ${existingTables}`);
        }

        return ExitCode.Success;
    }
}
