import type { Instant } from "#voltis/modules/DateTime/Instant";

/** What the framework hands the notice sent to the address an account had before a change. */
export type EmailChangeNoticeMailProps = {
    /** The address the change gave the account. */
    readonly newEmail: string;

    /** When the address was changed. */
    readonly changedAt: Instant;
};
