import type { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import type { SessionCookieChange, SessionStoredState } from "@voltis/modules/Session/Types/SessionFinalisation";

/**
 * What a request's one save came to: the cookie the response must
 * carry for it, how the stored session now stands beside the request's
 * own, and the events that report it, in the order they are dispatched.
 */
export type SessionSaveResult = {
    readonly cookie: SessionCookieChange;
    readonly storedState: SessionStoredState;
    readonly events: readonly FrameworkEvent[];
};
