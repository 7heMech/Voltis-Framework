import type { Instant } from "@voltis/modules/DateTime/Instant";

/**
 * What asking the link store for a new link came to:
 *
 * - `issued`: a link was stored. `token` is the one copy of its token,
 *   which goes into the email and is kept nowhere else.
 * - `too-soon`: a link of that kind was made for the user less than its
 *   `resendAfter` setting ago, and nothing was stored.
 */
export type IssuedLink =
    | {
        readonly outcome: "issued";

        /** The link's row, for deleting it when its email could not be sent. */
        readonly linkId: string;
        readonly token: string;
        readonly expiresAt: Instant;
    }
    | { readonly outcome: "too-soon" };
