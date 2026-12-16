import { getGlobalEncryptionManager } from "#voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import type { EncryptionManager } from "#voltis/modules/Encryption/EncryptionManager";

/**
 * Returns the currently bound `EncryptionManager`. Pairs with
 * `hash()`, `log()`, `clock()`, and `config()` as a function-style
 * accessor that's convenient inside expressions:
 *
 *   ```ts
 *   const token = await lockbox().encrypt(value);
 *   const value = await lockbox().decrypt(token);
 *   ```
 *
 * Functionally equivalent to `Lockbox.current()` — pick whichever
 * reads more naturally at the call site. The framework uses
 * `lockbox()` where the manager is one expression in a longer
 * chain, and `Lockbox.*` where the static-class form is cleaner.
 */
export function lockbox(): EncryptionManager
{
    return getGlobalEncryptionManager();
}
