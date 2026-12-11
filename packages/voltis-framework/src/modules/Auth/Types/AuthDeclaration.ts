import type { AuthMailClasses } from "#voltis/modules/Auth/Types/AuthMailClasses";
import type { ConfigurableUsersTable } from "#voltis/modules/Auth/Types/ConfigurableUsersTable";
import type { ImpersonationRule } from "#voltis/modules/Auth/Types/ImpersonationRule";

/**
 * What an app tells the framework with `Auth.configure()`: the things
 * the framework cannot find by itself, because they are the app's own
 * code.
 */
export interface AuthDeclaration
{
    /**
     * The app's users table, the one its `declare module 'voltis/auth'`
     * block names. Auth reads and writes users through it.
     */
    readonly users: ConfigurableUsersTable;

    /**
     * The app's mail classes for the emails auth sends: the password
     * reset, the first password, the verification code, the magic link,
     * and the code and the notice for a change of email address. Each extends a base of the framework's, and the app writes
     * its subject and its bodies.
     */
    readonly mail?: AuthMailClasses;

    /**
     * Who may sign in as whom, for `context.auth.impersonate()`: given
     * the signed-in user and the user they ask to be signed in as, it
     * allows it only by answering exactly `true`. It is asked again on
     * every request made while it lasts. With no rule, nobody can.
     */
    readonly allowImpersonationWhen?: ImpersonationRule;
}
