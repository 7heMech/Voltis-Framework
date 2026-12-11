import type { Instant } from "#voltis/modules/DateTime/Instant";

/**
 * What the code store answers when the mail sender asks it to issue the
 * code of a user's pending change of address, just before the code is
 * mailed:
 *
 * - `issued`: the code was stored, as a hash, in the change's row, and
 *   is to be mailed to the address the change is to.
 * - `no-change-waiting`: no change of the user's waits for a code, so
 *   nothing was stored and nothing is mailed. The change was cancelled,
 *   confirmed or dropped since its code was asked for, it has its code
 *   already, or an earlier send of its code failed.
 */
export type IssuedAddressChangeCode =
    | {
        readonly outcome: "issued";

        /** The change's row, for recording on it that the code's email could not be sent. */
        readonly codeId: string;

        /** The address the change is to, which the code is mailed to. */
        readonly emailAddress: string;
        readonly expiresAt: Instant;
    }
    | { readonly outcome: "no-change-waiting" };
