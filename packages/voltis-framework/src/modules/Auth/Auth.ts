import type { AuthManager } from "#voltis/modules/Auth/AuthManager";
import { getGlobalAuthManager, setGlobalAuthManager } from "#voltis/modules/Auth/Internal/GlobalAuthManagerAccessor";
import type { AuthDeclaration } from "#voltis/modules/Auth/Types/AuthDeclaration";
import type { AuthInstallationStatus } from "#voltis/modules/Auth/Types/AuthInstallationStatus";
import type { AuthUser } from "#voltis/modules/Auth/Types/AuthUser";
import type { AuthUserId } from "#voltis/modules/Auth/Types/AuthUserId";
import type { CreateUserOptions } from "#voltis/modules/Auth/Types/CreateUserOptions";
import type { DeleteUserOptions } from "#voltis/modules/Auth/Types/DeleteUserOptions";
import type { NewUser } from "#voltis/modules/Auth/Types/NewUser";
import type { ChangeEmailOptions } from "#voltis/modules/Auth/Types/ChangeEmailOptions";

/**
 * Static facade for the user store: any user, anywhere, with no
 * request needed.
 *
 *   ```ts
 *   const user = await Auth.createUser({ email, password, firstName, lastName });
 *   const same = await Auth.findUser(user.id);
 *   await Auth.changeEmail(user.id, 'ada@example.com');
 *   await Auth.deleteUser(user.id);
 *   ```
 *
 * It is not `context.auth`, which is the person signed in on one
 * request. Each call delegates to the bound `AuthManager`, which code
 * with a constructor can also inject by its type: the facade and the
 * injected object are the same instance.
 */
export abstract class Auth
{
    public static readonly displayName: string = "Auth";

    /**
     * Tells the framework which table is the app's users table, which
     * of its mail classes is each of auth's emails, and, with
     * `allowImpersonationWhen`, who may sign in as another user. Called
     * once, in the `boot()` of the module that declares the table.
     */
    public static configure(declaration: AuthDeclaration): void
    {
        getGlobalAuthManager().configure(declaration);
    }

    /**
     * Creates a user from one object of the table's own columns, with
     * `password` in place of the hash. The password may be left out,
     * and `{ emailVerified: true }` marks the address verified.
     */
    public static async createUser(input: NewUser, options?: CreateUserOptions): Promise<AuthUser>
    {
        return await getGlobalAuthManager().createUser(input, options);
    }

    /**
     * Deletes a user and revokes their sessions, and answers whether
     * there was a user to delete. The row is retired when the users
     * table has soft deletes, unless `{ hardDelete: true }` is given,
     * which deletes it for good.
     */
    public static async deleteUser(userId: AuthUserId, options?: DeleteUserOptions): Promise<boolean>
    {
        return await getGlobalAuthManager().deleteUser(userId, options);
    }

    /**
     * Replaces a user's email address at once, and answers the user as
     * they now are. By default the new address is unverified, the user
     * is signed out everywhere, and a notice goes to the address the
     * account had. Each default has an option that turns it off.
     */
    public static async changeEmail(userId: AuthUserId, emailAddress: string, options?: ChangeEmailOptions): Promise<AuthUser>
    {
        return await getGlobalAuthManager().changeEmail(userId, emailAddress, options);
    }

    /** The user with this id, or `null`. */
    public static async findUser(userId: AuthUserId): Promise<AuthUser | null>
    {
        return await getGlobalAuthManager().findUser(userId);
    }

    /** The user with this id, or `UserNotFoundError`, answered with a `404`. */
    public static async findUserOrFail(userId: AuthUserId): Promise<AuthUser>
    {
        return await getGlobalAuthManager().findUserOrFail(userId);
    }

    /** The user with this address, compared without regard to letter case, or `null`. */
    public static async findUserByEmail(emailAddress: string): Promise<AuthUser | null>
    {
        return await getGlobalAuthManager().findUserByEmail(emailAddress);
    }

    /**
     * Whether everything signing in needs is installed: the database,
     * the session table, the users table and its columns, the tables
     * of links and codes, and a mail sender. It answers
     * `{ installed: true }`, or `{ installed: false, missing }`, each
     * entry naming one thing that is missing with the command that
     * puts it right. A database that cannot be reached is an entry,
     * never a thrown error.
     */
    public static async installationStatus(): Promise<AuthInstallationStatus>
    {
        return await getGlobalAuthManager().installationStatus();
    }

    /**
     * Replaces the bound manager. For tests: an injected `AuthManager`
     * resolved before the call is not replaced with it.
     */
    public static bind(manager: AuthManager): void
    {
        setGlobalAuthManager(manager);
    }

    /** The bound `AuthManager`. */
    public static current(): AuthManager
    {
        return getGlobalAuthManager();
    }
}
