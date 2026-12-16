import { AuthManager } from "#voltis/modules/Auth/AuthManager";
import { Command } from "#voltis/modules/Console/Command";
import type { Input } from "#voltis/modules/Console/Input/Input";
import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";
import { ExitCode } from "#voltis/modules/Console/Types/ExitCode";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";

/**
 * Implements `voltis auth:install-tables`: creates the app's users
 * table, with the framework's columns, and the three tables auth keeps
 * its reset links, magic links and verification codes in, or shows the
 * SQL. It needs the booted app, since the users table's name, its key
 * and its options come from the declaration the app gave
 * `Auth.configure()`, and it can run again safely.
 *
 * It creates the framework's columns of the users table only, and ends
 * by naming each column the declaration has and the table lacks, which
 * the app adds to the database itself.
 */
export class AuthInstallTablesCommand extends Command
{
    public static override readonly displayName: string = "AuthInstallTablesCommand";

    public static readonly signature = defineSignature("auth:install-tables")
        .flag("print", {
            description: "Show the SQL instead of running it"
        });

    public static readonly description = "Create the users table, with the columns auth needs, and the tables for its links and codes.";

    public async handle(input: Input<typeof AuthInstallTablesCommand.signature>): Promise<number>
    {
        const application = this.context.application;

        if (application === null)
        {
            this.fail(
                "auth:install-tables needs a booted Voltis application — run it from inside a Voltis project directory."
            );
        }

        // The container only uses this class as a lookup token and never
        // calls `new` on it; the cast bridges the strict variance on the
        // constructor signature.
        const authManager = await application.container.resolve(AuthManager as unknown as ServiceConstructor<AuthManager>);
        const installer = await authManager.tableInstaller();

        if (input.option("print"))
        {
            for (const sqlLine of installer.schemaSql().split("\n"))
            {
                this.io.line(this.io.sanitise(sqlLine));
            }

            return ExitCode.Success;
        }

        const report = await installer.install();
        const safeTableName = this.io.sanitise(report.usersTableName);

        if (report.createdTables.length > 0)
        {
            this.io.success(`Created: ${this.sanitisedList(report.createdTables)}.`);
        }

        if (report.existingTables.length > 0)
        {
            this.io.comment(`Already installed: ${this.sanitisedList(report.existingTables)}.`);
        }

        if (report.declaredColumnsNotInDatabase.length > 0)
        {
            const safeColumnNames = report.declaredColumnsNotInDatabase.map((columnName) => this.io.sanitise(columnName)).join(", ");
            const safeFirstColumnName = this.io.sanitise(report.declaredColumnsNotInDatabase[0] as string);

            this.io.comment(
                `Your users table's declaration also names these columns, which '${safeTableName}' does not have yet: ` +
                `${safeColumnNames}. They are your app's own columns, and this command creates only the ones auth ` +
                "needs. Add each one with a migration in database/migrations/, which `bun voltis db:migrate` runs, " +
                "holding a statement such as:"
            );
            this.io.line(`    ALTER TABLE ${safeTableName} ADD COLUMN ${safeFirstColumnName} <its type>;`);
            this.io.comment("Then run this command again: it lists any column that is still missing.");
        }

        return ExitCode.Success;
    }

    private sanitisedList(tableNames: readonly string[]): string
    {
        return tableNames.map((tableName) => this.io.sanitise(tableName)).join(", ");
    }
}
