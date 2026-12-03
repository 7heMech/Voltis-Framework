import type { Instant } from "@voltis/modules/DateTime/Instant";

/**
 * What asking the code store for a new code came to:
 *
 * - `issued`: a code was stored, as a hash.
 * - `too-soon`: a code for that purpose was made for the user less than
 *   `auth.verification.resendAfter` ago, and nothing was stored.
 */
export type IssuedCode =
    | {
        readonly outcome: "issued";

        /** The code's row, for deleting it when its email could not be sent. */
        readonly codeId: string;
        readonly expiresAt: Instant;
    }
    | { readonly outcome: "too-soon" };
