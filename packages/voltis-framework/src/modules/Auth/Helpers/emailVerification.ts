import type { EmailVerifier } from "@voltis/modules/Auth/EmailVerifier";
import { getGlobalEmailVerifier } from "@voltis/modules/Auth/Internal/GlobalEmailVerifierAccessor";

/**
 * Returns the bound `EmailVerifier`, as a function-style accessor that
 * reads well inside an expression:
 *
 *   ```ts
 *   await emailVerification().send(context.auth.userOrFail());
 *   ```
 *
 * The same object as `EmailVerification.current()`.
 */
export function emailVerification(): EmailVerifier
{
    return getGlobalEmailVerifier();
}
