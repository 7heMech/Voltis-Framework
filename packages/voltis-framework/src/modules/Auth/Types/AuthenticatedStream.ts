import type { ActiveImpersonation } from "@voltis/modules/Auth/Types/ActiveImpersonation";
import type { StreamedResponseBody } from "@voltis/modules/Http/Streaming/StreamedResponseBody";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * One open streamed response of a signed-in request, as
 * `AuthenticatedStreamRegistry` keeps it: the stream itself, and how its session
 * stood when it was registered, which it is held to while it stays
 * open.
 */
export type AuthenticatedStream = {
    readonly engine: StreamedResponseBody;

    /** The row id of the session the stream's request was made on. */
    readonly sessionId: string;

    /** The session's own user: the impersonator, while signed in as another user. */
    readonly sessionUserId: SessionUserId;

    /**
     * The sessions-invalidated stamp the session held when the stream
     * was last judged. Replaced when the session itself is found to
     * hold its user's newer stamp.
     */
    establishedStamp: string;

    /** The impersonation the stream's request acted under, or `null` when its user acted as themself. */
    readonly impersonation: ActiveImpersonation | null;
};
