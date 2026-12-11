import type { AuthSettings } from "#voltis/modules/Auth/AuthSettings";
import { AuthLinkKind } from "#voltis/modules/Auth/Enums/AuthLinkKind";
import { AuthMailKind } from "#voltis/modules/Auth/Enums/AuthMailKind";
import { SignInFailureReason } from "#voltis/modules/Auth/Enums/SignInFailureReason";
import type { AuthMailOutbox } from "#voltis/modules/Auth/Internal/AuthMailOutbox";
import type { ConfiguredAuth } from "#voltis/modules/Auth/Internal/ConfiguredAuth";
import { EmailAddressRule } from "#voltis/modules/Auth/Internal/EmailAddressRule";
import type { AuthLinkStore } from "#voltis/modules/Auth/Links/AuthLinkStore";
import { AuthLinkTokenFormat } from "#voltis/modules/Auth/Links/AuthLinkTokenFormat";
import type { MagicLinkUse } from "#voltis/modules/Auth/Types/MagicLinkUse";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * Magic sign-in links, behind the `MagicLinks` facade and the
 * `magicLinks()` helper, and injectable by its type.
 *
 * - **A magic link is another way to sign in, and nothing more.** It
 *   never changes a password, never signs out a session and never
 *   verifies an address.
 * - **It works only for an address that is verified.** For any other,
 *   nothing is sent.
 * - **A request for one answers the same for every address:** one with
 *   no account, one that is not verified, one that was sent a link less
 *   than `auth.magicLinks.resendAfter` ago, and one whose email could
 *   not be queued or sent.
 * - **A link works once, for the address it was mailed to.** It is
 *   used by `context.auth.authenticateWithMagicLink()`, which the
 *   button on the link's page posts to: opening a link does nothing.
 *
 * It holds settings and nothing about any request or any user.
 */
export class MagicLinkManager
{
    public static readonly displayName: string = "MagicLinkManager";

    public constructor(
        private readonly configuredAuth: ConfiguredAuth,
        private readonly linkStore: AuthLinkStore,
        private readonly mailOutbox: AuthMailOutbox,
        private readonly settings: AuthSettings
    ) {}

    /**
     * Sends a magic sign-in link to the user with this address, when
     * their address is verified, and resolves with nothing, for every
     * address.
     */
    public async send(emailAddress: string): Promise<void>
    {
        const call = "MagicLinks.send()";
        const usersTable = this.configuredAuth.usersTable(call);

        // Decided before the address is looked up, so a refusal says
        // nothing about whether it has an account.
        await this.mailOutbox.requireSendable(call, AuthMailKind.MagicLink);

        const normalisedAddress = EmailAddressRule.normalise(emailAddress);
        const storedRow = normalisedAddress === null ? null : await usersTable.findByEmail(normalisedAddress);

        if (storedRow === null || storedRow["emailVerifiedAt"] === null)
        {
            return;
        }

        const userId = storedRow["id"] as SessionUserId;

        if (await this.linkStore.wasIssuedWithin(AuthLinkKind.MagicLink, userId, this.settings.magicLinkResendAfterMs))
        {
            return;
        }

        await this.mailOutbox.handOverWithOneAnswer({ kind: AuthMailKind.MagicLink, userId: userId });
    }

    /**
     * Uses the link a token belongs to, for
     * `context.auth.authenticateWithMagicLink()`, and answers who it
     * signs in, or why it signs nobody in. The link is used under a
     * lock on its user's row, by the statement that deletes it, so two
     * requests with one token cannot both use it.
     */
    public async useLink(token: unknown): Promise<MagicLinkUse>
    {
        const usersTable = this.configuredAuth.usersTable("context.auth.authenticateWithMagicLink()");
        const tokenHash = AuthLinkTokenFormat.hashOfCandidate(token);
        const linkUserId = tokenHash === null ? null : await this.linkStore.findUserIdOfUsableLink(AuthLinkKind.MagicLink, tokenHash);

        if (tokenHash === null || linkUserId === null)
        {
            return { outcome: "refused", reason: SignInFailureReason.MagicLinkUnusable, userId: null };
        }

        const linkStore = this.linkStore;

        return await usersTable.lockRow(linkUserId, async function(lockedUser): Promise<MagicLinkUse>
        {
            if (lockedUser === null || await linkStore.use(lockedUser, AuthLinkKind.MagicLink, tokenHash) === false)
            {
                return { outcome: "refused", reason: SignInFailureReason.MagicLinkUnusable, userId: linkUserId };
            }

            // A link is only mailed to a verified address, so this is an
            // address whose verified state was cleared since.
            if (lockedUser.emailVerifiedAt === null)
            {
                return { outcome: "refused", reason: SignInFailureReason.MagicLinkUnverifiedAddress, userId: lockedUser.id };
            }

            return {
                outcome: "usable",
                userId: lockedUser.id,
                sessionsInvalidatedStamp: lockedUser.sessionsInvalidatedStamp,
            };
        });
    }
}
