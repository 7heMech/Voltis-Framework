import type { Instant } from "#voltis/modules/DateTime/Instant";

/** What the framework hands an email verification email. */
export type EmailVerificationMailProps = {
    /** The code the user types in, as two groups of four, such as `K7QM-4XTP`. */
    readonly code: string;

    /** When the code stops working. */
    readonly expiresAt: Instant;

    /**
     * The full address of the page the user types the code into,
     * `auth.pages.verifyEmail` on `app.url`. It carries no token and no
     * address: opening it verifies nothing, and the page asks a visitor
     * who is not signed in to sign in first.
     */
    readonly verifyUrl: string;
};
