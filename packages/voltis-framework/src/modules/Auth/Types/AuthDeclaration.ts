import type { AuthMailClasses } from "@voltis/modules/Auth/Types/AuthMailClasses";
import type { ConfigurableUsersTable } from "@voltis/modules/Auth/Types/ConfigurableUsersTable";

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
     * reset, the first password, the verification code and the magic
     * link. Each extends a base of the framework's, and the app writes
     * its subject and its bodies.
     */
    readonly mail?: AuthMailClasses;
}
