import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * One user signed in as another, as the session's framework values
 * record it. The session itself stays the impersonator's.
 */
export type ActiveImpersonation = {
    /** The user who is doing it, who is the session's own user. */
    readonly impersonatorId: SessionUserId;

    /** The user the impersonator is signed in as. */
    readonly userId: SessionUserId;

    readonly startedAt: Instant;

    /** How long it may last from `startedAt`, in milliseconds. */
    readonly maxDurationMs: number;

    /** When it ends by itself: `startedAt` and `maxDurationMs` together. */
    readonly endsAt: Instant;

    /** Whether a request that would change something is refused while it lasts. */
    readonly isReadOnly: boolean;
};
