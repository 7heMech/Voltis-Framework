import type { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import type { SessionCookieChange } from "@voltis/modules/Session/Types/SessionFinalisation";

/**
 * What a request's one save left to do once it stands: the cookie the
 * response must carry for it, and the events that report it, in the
 * order they are dispatched.
 */
export type SessionSaveResult = {
    readonly cookie: SessionCookieChange;
    readonly events: readonly FrameworkEvent[];
};
