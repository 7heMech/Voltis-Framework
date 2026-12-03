import { Auth } from 'voltis/auth';
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { Router } from 'voltis/http';
import { ConfirmNewEmailMail } from '@modules/Users/Application/Mail/ConfirmNewEmailMail';
import { EmailChangedNoticeMail } from '@modules/Users/Application/Mail/EmailChangedNoticeMail';
import { ResetPasswordMail } from '@modules/Users/Application/Mail/ResetPasswordMail';
import { SetYourPasswordMail } from '@modules/Users/Application/Mail/SetYourPasswordMail';
import { SignInLinkMail } from '@modules/Users/Application/Mail/SignInLinkMail';
import { VerifyEmailMail } from '@modules/Users/Application/Mail/VerifyEmailMail';
import { users } from '@modules/Users/Infrastructure/Persistence/Schema/UsersTable';
import { registerUsersRoutes } from '@modules/Users/Interface/Routes/users.routes';

/**
 * The module that owns the app's users: their table, the emails the
 * framework sends them, what the framework is told about both, and the
 * routes that sign a user up, in and out, reset a password, verify an
 * address, change an address, sign in by a mailed link, and sign an
 * admin in as another user.
 *
 * The framework cannot find the users table by itself, since the table
 * is this app's own code, so this module names it, once, as it boots,
 * with the app's mail class for each email auth sends. From then on
 * the web group's middleware loads the signed-in user of each request,
 * and Auth creates, deletes and finds users through that table.
 *
 * Its pages open with no database, and show what is left to set up.
 * Signing in needs the session table and the users tables:
 * `bun voltis session:install-table`, then `bun voltis users:install`,
 * the module's own command, which creates auth's tables and adds this
 * app's own columns of the users table.
 */
export class UsersModule extends Module
{
    public static readonly displayName: string = 'UsersModule';

    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the controllers use the framework's own Auth.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        Auth.configure({
            users,

            // The app's own class for each email auth sends. Each
            // extends a base of the framework's, which hands it the
            // link or the code, and writes the email around it.
            mail: {
                passwordReset: ResetPasswordMail,
                firstPassword: SetYourPasswordMail,
                emailVerification: VerifyEmailMail,
                magicLink: SignInLinkMail,
                emailChangeCode: ConfirmNewEmailMail,
                emailChangeNotice: EmailChangedNoticeMail,
            },

            // Who may sign in as another user, for support: an admin,
            // as anyone who is not one. The framework asks this when it
            // starts and again on every request while it lasts, and
            // only an answer of exactly true allows it. With no rule
            // here, nobody could.
            allowImpersonationWhen: (signedInUser, targetUser) => signedInUser.isAdmin && targetUser.isAdmin === false,
        });

        const router = await container.resolve(Router);
        registerUsersRoutes(router);
    }
}
