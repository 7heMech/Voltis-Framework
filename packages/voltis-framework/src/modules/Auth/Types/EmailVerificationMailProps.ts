import type { Instant } from "@voltis/modules/DateTime/Instant";

/** What the framework hands an email verification email. */
export type EmailVerificationMailProps = {
    /** The code the user types in, as two groups of four, such as `K7QM-4XTP`. */
    readonly code: string;

    /** When the code stops working. */
    readonly expiresAt: Instant;
};
