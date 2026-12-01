import { getGlobalMagicLinkManager, setGlobalMagicLinkManager } from "@voltis/modules/Auth/Internal/GlobalMagicLinkManagerAccessor";
import type { MagicLinkManager } from "@voltis/modules/Auth/MagicLinkManager";

/**
 * Static facade for magic sign-in links.
 *
 *   ```ts
 *   await MagicLinks.send(input.email);
 *   ```
 *
 * The link's page posts its token to a route that calls
 * `context.auth.authenticateWithMagicLink()`, which signs the user in.
 * Each call here delegates to the bound `MagicLinkManager`, which code
 * with a constructor can also inject by its type: the facade and the
 * injected object are the same instance.
 */
export abstract class MagicLinks
{
    public static readonly displayName: string = "MagicLinks";

    /**
     * Sends a magic sign-in link to the user with this address, when
     * their address is verified. It answers the same for every address.
     */
    public static async send(emailAddress: string): Promise<void>
    {
        await getGlobalMagicLinkManager().send(emailAddress);
    }

    /**
     * Replaces the bound manager. For tests: an injected
     * `MagicLinkManager` resolved before the call is not replaced with
     * it.
     */
    public static bind(manager: MagicLinkManager): void
    {
        setGlobalMagicLinkManager(manager);
    }

    /** The bound `MagicLinkManager`. */
    public static current(): MagicLinkManager
    {
        return getGlobalMagicLinkManager();
    }
}
