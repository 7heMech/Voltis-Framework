import { getGlobalHashManager } from "#voltis/modules/Hashing/Internal/GlobalHashManagerAccessor";
import type { HashManager } from "#voltis/modules/Hashing/HashManager";

/**
 * Returns the currently bound `HashManager`. Pairs with `log()`,
 * `clock()`, and `config()` as a function-style accessor that's
 * convenient inside expressions:
 *
 *   ```ts
 *   const stored = await hash().make(input);
 *   const valid  = await hash().verify(input, stored);
 *   ```
 *
 * Functionally equivalent to `Hash.current()` — pick whichever
 * reads more naturally at the call site. The framework uses
 * `hash()` in places where the manager is just one expression in
 * a longer chain, and `Hash.*` where the static-class form is
 * cleaner.
 */
export function hash(): HashManager
{
    return getGlobalHashManager();
}
