import { getGlobalMagicLinkManager } from "@voltis/modules/Auth/Internal/GlobalMagicLinkManagerAccessor";
import type { MagicLinkManager } from "@voltis/modules/Auth/MagicLinkManager";

/**
 * Returns the bound `MagicLinkManager`, as a function-style accessor
 * that reads well inside an expression:
 *
 *   ```ts
 *   await magicLinks().send(input.email);
 *   ```
 *
 * The same object as `MagicLinks.current()`.
 */
export function magicLinks(): MagicLinkManager
{
    return getGlobalMagicLinkManager();
}
