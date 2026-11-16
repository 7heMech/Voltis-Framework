import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { SessionDevice } from "@voltis/modules/Session/Types/SessionDevice";

/**
 * One of a user's live sessions, as `SessionManager.listForUser()`
 * answers it, for a "your devices" page. It carries nothing secret: never
 * the ID in the session's cookie, its hash or its values.
 *
 * The IP address and user agent are those of the last request that wrote
 * to the session: one that changed it, or the first after
 * `session.activityRenewalInterval` had passed. Both come from the
 * client, so treat them as untrusted text when rendering them.
 */
export type SessionSummary = {
    /** The session's own id: compare it with `context.session.id` to mark the current device. */
    readonly id: string;

    readonly ipAddress: string | null;

    readonly userAgent: string | null;

    /** What the user agent says about the device, or `null` when it says nothing usable. */
    readonly device: SessionDevice | null;

    readonly createdAt: Instant;

    readonly lastActivityAt: Instant;

    /**
     * The absolute deadline. The session ends sooner if it goes unused for
     * longer than `session.idleTimeout`.
     */
    readonly expiresAt: Instant;
};
