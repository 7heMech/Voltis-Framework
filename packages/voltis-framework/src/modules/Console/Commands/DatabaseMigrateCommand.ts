import { Command } from "@voltis/modules/Console/Command";
import { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
import type { Input } from "@voltis/modules/Console/Input/Input";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { MigrationFolder } from "@voltis/modules/Database/Migrations/MigrationFolder";
import { MigrationRunner } from "@voltis/modules/Database/Migrations/MigrationRunner";
import type { MigrationFile } from "@voltis/modules/Database/Migrations/Types/MigrationFile";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";

/**
 * Implements `voltis db:migrate`: runs the app's migrations in
 * `database/migrations/` that have not run on the database yet, in
 * order, and records each one. It is the basic support the MVP ships,
 * plain SQL files run in order, and is replaced when full migrations
 * land. It needs the booted app for `config/database.ts`, and it can run
 * again safely: a migration that has run is skipped.
 *
 * Every migration it will run is read before the first one runs, so a
 * migration that cannot be read stops the command with nothing run. A
 * migration that fails rolls back on its own, and stops the command: the
 * migrations before it stand, and the ones after it have not run.
 */
export class DatabaseMigrateCommand extends Command
{
    public static override readonly displayName: string = "DatabaseMigrateCommand";

    public static readonly signature = defineSignature("db:migrate")
        .option("connection", {
            description: "The database connection to run them on, when not the app's default"
        })
        .flag("dry-run", {
            description: "List the migrations that would run, and run none"
        });

    public static readonly description = "Run the app's migrations in database/migrations/ that have not run yet.";

    public async handle(input: Input<typeof DatabaseMigrateCommand.signature>): Promise<number>
    {
        const application = this.context.application;

        if (application === null)
        {
            this.fail(
                "db:migrate needs a booted Voltis application — run it from inside a Voltis project directory."
            );
        }

        const folder = new MigrationFolder(application.applicationBasePath);
        const listing = await folder.list();

        if (listing.outcome === "no-folder")
        {
            this.io.comment(`There is no ${MigrationFolder.RELATIVE_PATH}/ folder, so there are no migrations to run.`);

            return ExitCode.Success;
        }

        if (listing.outcome === "misnamed")
        {
            this.fail(
                `These files in ${MigrationFolder.RELATIVE_PATH}/ are not named as a migration is, so no migration was run: `
                + `${this.io.sanitise(listing.fileNames.join(", "))}. `
                + "Name each one with a number, an underscore and a description, such as 0001_create_posts.sql.",
                ExitCode.Invalid
            );
        }

        const databases = await application.container.resolve(DatabaseManager);
        const connectionName = input.option("connection") ?? undefined;
        const runner = new MigrationRunner(databases.connection(connectionName));
        const pendingMigrations = await runner.pendingOf(listing.migrations);

        if (pendingMigrations.length === 0)
        {
            this.io.comment(`Every migration in ${MigrationFolder.RELATIVE_PATH}/ has run on this database.`);

            return ExitCode.Success;
        }

        if (input.option("dry-run"))
        {
            this.io.line("These migrations would run, in this order:");

            for (const migration of pendingMigrations)
            {
                this.io.line(`  ${this.io.sanitise(migration.name)}`);
            }

            return ExitCode.Success;
        }

        const sqlByMigration = await this.readEvery(folder, pendingMigrations);

        await runner.createRecordTable();

        let ranCount = 0;

        for (const [migration, sql] of sqlByMigration)
        {
            const ran = await this.runOne(runner, migration, sql, ranCount);

            if (ran)
            {
                ranCount += 1;
            }
        }

        return this.succeed(`Ran ${ranCount} ${ranCount === 1 ? "migration" : "migrations"}.`);
    }

    /** Every pending migration's SQL, in run order, or a failure naming the first that cannot be read. */
    private async readEvery(folder: MigrationFolder, migrations: readonly MigrationFile[]): Promise<Map<MigrationFile, string>>
    {
        const sqlByMigration = new Map<MigrationFile, string>();

        for (const migration of migrations)
        {
            const text = await folder.read(migration);
            const safeName = this.io.sanitise(migration.name);

            if (text.outcome === "empty")
            {
                this.fail(`${safeName} is empty, so no migration was run. Write the change it makes, or delete it.`);
            }

            if (text.outcome === "missing")
            {
                this.fail(`${safeName} is no longer a file that can be read (a symbolic link is never read), so no migration was run.`);
            }

            if (text.outcome === "not-utf-8")
            {
                this.fail(`${safeName} is not UTF-8 text, so no migration was run. Save it as UTF-8.`);
            }

            sqlByMigration.set(migration, text.sql);
        }

        return sqlByMigration;
    }

    /** Runs one migration, reporting it, and says whether it ran. A migration that fails stops the command. */
    private async runOne(runner: MigrationRunner, migration: MigrationFile, sql: string, ranBeforeCount: number): Promise<boolean>
    {
        const safeName = this.io.sanitise(migration.name);

        try
        {
            const result = await runner.run(migration, sql);

            if (result.outcome === "already-ran")
            {
                this.io.comment(`Skipped ${safeName}: another run on this database ran it first.`);

                return false;
            }

            this.io.line(`Ran ${safeName}`);

            return true;
        }
        catch (runError)
        {
            const reason = ThrownValueDescriber.messageOf(runError);

            throw new CommandFailedError(
                `${safeName} failed, and was rolled back: ${this.io.sanitise(reason)} `
                + `The ${ranBeforeCount} ${ranBeforeCount === 1 ? "migration" : "migrations"} before it ran and stand. `
                + "Fix it, and run db:migrate again.",
                ExitCode.Failure,
                { cause: runError }
            );
        }
    }
}
