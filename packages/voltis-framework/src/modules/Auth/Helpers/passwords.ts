import { getGlobalPasswordManager } from "#voltis/modules/Auth/Internal/GlobalPasswordManagerAccessor";
import type { PasswordManager } from "#voltis/modules/Auth/PasswordManager";

/**
 * Returns the bound `PasswordManager`, as a function-style accessor
 * that reads well inside an expression:
 *
 *   ```ts
 *   await passwords().sendResetLink(input.email);
 *   ```
 *
 * The same object as `Passwords.current()`.
 */
export function passwords(): PasswordManager
{
    return getGlobalPasswordManager();
}
