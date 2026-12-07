import type { PendingEmailChangeCodeState } from "@voltis/modules/Auth/Enums/PendingEmailChangeCodeState";
import type { Instant } from "@voltis/modules/DateTime/Instant";

/**
 * A change of address that waits to be confirmed, as the code store
 * reads its row. Every time is the database's own.
 */
export type WaitingAddressChange = {
    /** The row's id. */
    readonly id: string;

    /** The address the user asked to change to. */
    readonly emailAddress: string;

    /** When the newest code for the change was asked for. */
    readonly codeAskedForAt: Instant;

    readonly codeState: PendingEmailChangeCodeState;

    /** When the code stops working, or `null` while the row holds no code. */
    readonly codeExpiresAt: Instant | null;
};
