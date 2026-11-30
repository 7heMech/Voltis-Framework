import type { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import type { SessionCookieChange, SessionStoredState } from "@voltis/modules/Session/Types/SessionFinalisation";
import type { SessionSaveOutcome } from "@voltis/modules/Session/Types/SessionSaveOutcome";

/**
 * What a request's one save came to: the cookie the response must
 * carry for it, how the stored session now stands beside the request's
 * own, and the events that report it, in the order they are dispatched.
 */
export type SessionSaveResult = {
    readonly cookie: SessionCookieChange;
    readonly storedState: SessionStoredState;

    /** What the save did to the stored session. */
    readonly outcome: SessionSaveOutcome;

    /**
     * The id of the session the store holds for the request once the
     * save is over, or `null` when it holds none or the save was
     * superseded.
     */
    readonly storedSessionId: string | null;
    readonly events: readonly FrameworkEvent[];
};
