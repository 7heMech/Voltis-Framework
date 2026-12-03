import type { Instant } from "@voltis/modules/DateTime/Instant";

/** What the framework hands the email that carries the code for a change of address. */
export type EmailChangeCodeMailProps = {
    /** The code the user types in, as two groups of four, such as `K7QM-4XTP`. */
    readonly code: string;

    /** When the code stops working. */
    readonly expiresAt: Instant;
};
