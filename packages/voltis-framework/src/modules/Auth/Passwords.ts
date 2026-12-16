import { getGlobalPasswordManager, setGlobalPasswordManager } from "#voltis/modules/Auth/Internal/GlobalPasswordManagerAccessor";
import type { PasswordManager } from "#voltis/modules/Auth/PasswordManager";
import type { AuthUserId } from "#voltis/modules/Auth/Types/AuthUserId";
import type { FirstPasswordLinkReport } from "#voltis/modules/Auth/Types/FirstPasswordLinkReport";
import type { ResetPasswordInput } from "#voltis/modules/Auth/Types/ResetPasswordInput";
import type { SetPasswordOptions } from "#voltis/modules/Auth/Types/SetPasswordOptions";

/**
 * Static facade for passwords: the reset link, the first-password link,
 * and setting and checking a password.
 *
 *   ```ts
 *   await Passwords.sendResetLink(input.email);
 *   await Passwords.reset({ token: input.token, password: input.password });
 *   ```
 *
 * A signed-in user changing their own password is
 * `context.auth.changePassword()`, which checks the current one first.
 * Each call here delegates to the bound `PasswordManager`, which code
 * with a constructor can also inject by its type: the facade and the
 * injected object are the same instance.
 */
export abstract class Passwords
{
    public static readonly displayName: string = "Passwords";

    /**
     * Sends a reset link to the user with this address. It answers the
     * same for every address, whether or not it has an account.
     */
    public static async sendResetLink(emailAddress: string): Promise<void>
    {
        await getGlobalPasswordManager().sendResetLink(emailAddress);
    }

    /**
     * Sends a first-password link to an account made with no password,
     * and answers what it did, as `outcome`. A failed send carries its
     * `error`, and is answered, never thrown. For the app's own code: no
     * visitor's form should reach it.
     */
    public static async sendFirstPasswordLink(userId: AuthUserId): Promise<FirstPasswordLinkReport>
    {
        return await getGlobalPasswordManager().sendFirstPasswordLink(userId);
    }

    /**
     * Sets a new password with the token a reset link or a
     * first-password link carried. `{ invalidateSessions: false }`
     * leaves the user's sessions as they are. A token that sets no
     * password throws `InvalidResetLinkException`.
     */
    public static async reset(input: ResetPasswordInput, options?: SetPasswordOptions): Promise<void>
    {
        await getGlobalPasswordManager().reset(input, options);
    }

    /**
     * Sets a user's password with no link, for the app's own code, such
     * as a command or an admin page.
     */
    public static async set(userId: AuthUserId, password: string, options?: SetPasswordOptions): Promise<void>
    {
        await getGlobalPasswordManager().set(userId, password, options);
    }

    /** Whether `password` is the user's. It only checks, and changes nothing. */
    public static async verify(userId: AuthUserId, password: string): Promise<boolean>
    {
        return await getGlobalPasswordManager().verify(userId, password);
    }

    /**
     * Replaces the bound manager. For tests: an injected
     * `PasswordManager` resolved before the call is not replaced with
     * it.
     */
    public static bind(manager: PasswordManager): void
    {
        setGlobalPasswordManager(manager);
    }

    /** The bound `PasswordManager`. */
    public static current(): PasswordManager
    {
        return getGlobalPasswordManager();
    }
}
