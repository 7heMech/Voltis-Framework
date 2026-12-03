import { Auth } from 'voltis/auth';
import { defineSignature, ExitCode } from 'voltis/console';
import { db } from 'voltis/database';
import { app } from 'voltis/system';
import { ConsoleCommand } from '@shared/Interface/Commands/ConsoleCommand';

/**
 * `bun voltis users:install`: creates everything signing in needs in
 * the database, in two steps.
 *
 * First it runs the framework's own `auth:install-tables`, which
 * creates the users table with the columns auth needs, and auth's
 * tables for its links and codes. That command creates none of this
 * app's own columns, so the second step adds them: the two names and
 * isAdmin, as UsersTable.ts declares them.
 *
 * It can run again safely: a table or a column that is already there is
 * left as it is.
 *
 * Voltis has no migrations yet. Until it has, this command is where a
 * column you add to UsersTable.ts is added to the database: write it
 * into OWN_COLUMNS_SQL below, and run the command again.
 */
export class InstallUsersCommand extends ConsoleCommand
{
    public static override readonly displayName: string = 'InstallUsersCommand';

    public static readonly signature = defineSignature('users:install');

    public static readonly description = "Create the users table and auth's tables, then add this app's own user columns.";

    /**
     * This app's own columns of the users table, as UsersTable.ts
     * declares them. A new column is refused by a table that already
     * holds users unless it allows none or has a default, since their
     * rows would have nothing in it.
     */
    private static readonly OWN_COLUMNS_SQL: string =
        'alter table users ' +
        'add column if not exists first_name text not null, ' +
        'add column if not exists last_name text not null, ' +
        'add column if not exists is_admin boolean not null default false';

    public async handle(): Promise<number>
    {
        // Run quietly: the framework's command ends by saying that this
        // app's own columns are still to add, which is the next step
        // here. A failure of it is still shown.
        const { exitCode } = await app().callCommand('auth:install-tables', ['--quiet']);

        if (exitCode !== ExitCode.Success)
        {
            this.io.error('auth:install-tables did not finish, so this app\'s own columns were not added.');

            return exitCode;
        }

        await db().statement(InstallUsersCommand.OWN_COLUMNS_SQL);

        this.io.success('Auth\'s tables are in place: the users table, and the tables for its links and codes.');
        this.io.success('This app\'s own user columns are in place: first_name, last_name, is_admin.');

        const status = await Auth.installationStatus();

        if (status.installed)
        {
            return this.succeed('Sign-in is set up.');
        }

        this.io.comment('Still to set up:');

        for (const missingPart of status.missing)
        {
            this.io.line(`  - ${this.io.sanitise(missingPart.summary)}`);

            if (missingPart.command !== null)
            {
                this.io.line(`    ${this.io.sanitise(missingPart.command)}`);
            }
        }

        return ExitCode.Success;
    }
}
