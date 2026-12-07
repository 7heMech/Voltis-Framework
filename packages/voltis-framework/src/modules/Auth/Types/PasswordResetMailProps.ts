import type { Instant } from "@voltis/modules/DateTime/Instant";

/** What the framework hands a password reset email. */
export type PasswordResetMailProps = {
    /** The full address of the app's reset page, with the link's token in it. */
    readonly resetUrl: string;

    /** When the link stops working. */
    readonly expiresAt: Instant;
};
