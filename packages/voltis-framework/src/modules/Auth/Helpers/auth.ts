import type { AuthManager } from "@voltis/modules/Auth/AuthManager";
import { getGlobalAuthManager } from "@voltis/modules/Auth/Internal/GlobalAuthManagerAccessor";

/**
 * Returns the bound `AuthManager`, the user store, as a function-style
 * accessor that reads well inside an expression:
 *
 *   ```ts
 *   const user = await auth().findUser(id);
 *   ```
 *
 * The same object as `Auth.current()`. It is not `context.auth`, which
 * is one request's sign-in state: this creates, deletes and finds any
 * user, anywhere.
 */
export function auth(): AuthManager
{
    return getGlobalAuthManager();
}
