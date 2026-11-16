import type { SessionState } from "@voltis/modules/Session/Internal/SessionState";
import type { RequestSession } from "@voltis/modules/Session/RequestSession";
import type { SessionClient } from "@voltis/modules/Session/Types/SessionClient";
import type { SessionCookieChange, SessionFinalisation } from "@voltis/modules/Session/Types/SessionFinalisation";
import type { SessionLoading } from "@voltis/modules/Session/Types/SessionLoading";

/**
 * One request's session as the lifecycle holds it between starting it
 * and finalising it: what the request's cookie led to, the values the
 * request works on, and how far finalising has got.
 *
 * It is the only place the hash of the request's ID is held, inside
 * `loading`, and it is never handed to application code.
 */
export class StartedSession
{
    public static readonly displayName: string = "StartedSession";

    private currentFinalisation: SessionFinalisation = { stage: "pending" };

    public constructor(
        public readonly loading: SessionLoading,
        public readonly state: SessionState,
        public readonly session: RequestSession,
        public readonly client: SessionClient
    ) {}

    public get finalisation(): SessionFinalisation
    {
        return this.currentFinalisation;
    }

    public recordFinalised(cookie: SessionCookieChange): void
    {
        this.currentFinalisation = { stage: "finalised", cookie: cookie };
    }

    public recordSaveFailed(): void
    {
        this.currentFinalisation = { stage: "save-failed" };
    }
}
