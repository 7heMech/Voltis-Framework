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
}
