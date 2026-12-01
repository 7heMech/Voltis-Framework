import type { Instant } from "@voltis/modules/DateTime/Instant";

/** What the framework hands a magic sign-in email. */
export type MagicLinkMailProps = {
    /** The full address of the app's magic link page, with the link's token in it. */
    readonly signInUrl: string;

    /** When the link stops working. */
    readonly expiresAt: Instant;
};
