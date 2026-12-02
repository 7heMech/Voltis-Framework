import type { SignInFailureReason } from "@voltis/modules/Auth/Enums/SignInFailureReason";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * What checking an address and a password came to:
 *
 * - `matched`: the password is the user's. `sessionsInvalidatedStamp`
 *   is the user's stamp as the read that found the hash returned it,
 *   which the session is then established under.
 * - `failed`: it is not, for `reason`. `userId` is the user who has the
 *   address, or `null` when nobody has.
 */
export type PasswordCheckOutcome =
    | {
        readonly outcome: "matched";
        readonly userId: SessionUserId;
        readonly sessionsInvalidatedStamp: string;
    }
    | {
        readonly outcome: "failed";
        readonly reason: SignInFailureReason;
        readonly userId: SessionUserId | null;

        /** The address tried, trimmed, or `null` when what was given is not an email address. */
        readonly emailAddress: string | null;
    };
