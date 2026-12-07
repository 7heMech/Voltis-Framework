import type { Instant } from "@voltis/modules/DateTime/Instant";

/** What the framework hands a first-password email. */
export type FirstPasswordMailProps = {
    /** The full address of the app's set-password page, with the link's token in it. */
    readonly setPasswordUrl: string;

    /** When the link stops working. */
    readonly expiresAt: Instant;
};
