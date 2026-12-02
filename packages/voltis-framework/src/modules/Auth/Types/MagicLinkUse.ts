import type { SignInFailureReason } from "@voltis/modules/Auth/Enums/SignInFailureReason";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * What using a magic link's token came to:
 *
 * - `usable`: the link was the user's and is now used up.
 *   `sessionsInvalidatedStamp` is the user's stamp as the read that
 *   used the link found it, which the session is established under.
 * - `refused`: the token signs nobody in, for `reason`. `userId` is the
 *   user the link was made for, or `null` when the token is no link's.
 */
export type MagicLinkUse =
    | {
        readonly outcome: "usable";
        readonly userId: SessionUserId;
        readonly sessionsInvalidatedStamp: string;
    }
    | {
        readonly outcome: "refused";
        readonly reason: SignInFailureReason;
        readonly userId: SessionUserId | null;
    };
