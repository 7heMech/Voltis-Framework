import { AuthInstallationGap } from 'voltis/auth';
import type { AuthInstallationGapReport, AuthInstallationStatus } from 'voltis/auth';
import { Resource } from 'voltis/http';
import type { AuthSetupJson, AuthSetupStepJson } from '@modules/Users/Interface/Resources/AuthSetupJson';

/**
 * Shapes the framework's answer to "is sign-in installed?" for the
 * set-up page: each thing that is missing, with the command that puts
 * it right.
 *
 * The framework names its own command, `auth:install-tables`, which
 * creates only the columns auth needs. This app's users table has
 * columns of its own, so it has a command of its own, `users:install`,
 * which runs the framework's and then adds them. That is the command
 * the page shows for anything about those tables.
 *
 * TODO (before launch): once sign-in is set up, delete this file with
 * the set-up guide. AuthSetupGuide.vue, in modules/Users/resources/pages/,
 * lists every piece.
 */
export class AuthSetupResource extends Resource<AuthInstallationStatus>
{
    public static readonly displayName: string = 'AuthSetupResource';

    private static readonly INSTALL_USERS_COMMAND: string = 'bun voltis users:install';

    /** What `users:install` puts right: the users table, the app's own columns of it, and auth's other tables. */
    private static readonly GAPS_USERS_INSTALL_CLOSES: readonly AuthInstallationGap[] = [
        AuthInstallationGap.UsersTable,
        AuthInstallationGap.UsersTableColumns,
        AuthInstallationGap.TokenTables,
    ];

    public toJson(status: AuthInstallationStatus): AuthSetupJson
    {
        if (status.installed)
        {
            return { installed: true, steps: [] };
        }

        const steps: AuthSetupStepJson[] = [];

        for (const missingPart of status.missing)
        {
            const command = AuthSetupResource.commandFor(missingPart);
            const previousStep = steps.at(-1);

            // What one command puts right is one step, however many
            // things it creates.
            if (previousStep !== undefined && command !== null && previousStep.command === command)
            {
                steps[steps.length - 1] = { summary: `${previousStep.summary} ${missingPart.summary}`, command: command };
            }
            else
            {
                steps.push({ summary: AuthSetupResource.summaryFor(missingPart), command: command });
            }
        }

        return { installed: false, steps: steps };
    }

    /**
     * The framework's sentence, with where this app keeps the setting
     * when the database itself is what is missing: the framework
     * cannot know that an app's config reads it from `.env`.
     */
    private static summaryFor(missingPart: AuthInstallationGapReport): string
    {
        const isAboutTheDatabase = missingPart.gap === AuthInstallationGap.DatabaseUnreachable
            || missingPart.gap === AuthInstallationGap.DatabaseNotConfigured;

        return isAboutTheDatabase
            ? `${missingPart.summary} The database this app uses is set by the DB_ lines of its .env file.`
            : missingPart.summary;
    }

    private static commandFor(missingPart: AuthInstallationGapReport): string | null
    {
        return AuthSetupResource.GAPS_USERS_INSTALL_CLOSES.includes(missingPart.gap)
            ? AuthSetupResource.INSTALL_USERS_COMMAND
            : missingPart.command;
    }
}
