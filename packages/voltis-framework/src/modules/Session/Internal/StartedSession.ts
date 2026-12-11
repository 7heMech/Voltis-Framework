import type { SessionIdentity } from "#voltis/modules/Session/Internal/SessionIdentity";
import type { SessionState } from "#voltis/modules/Session/Internal/SessionState";
import type { RequestSession } from "#voltis/modules/Session/RequestSession";
import type { SessionClient } from "#voltis/modules/Session/Types/SessionClient";
import type { SessionCookieChange, SessionFinalisation, SessionStoredState } from "#voltis/modules/Session/Types/SessionFinalisation";
import type { SessionHeldLock } from "#voltis/modules/Session/Types/SessionHeldLock";
import type { SessionLoading } from "#voltis/modules/Session/Types/SessionLoading";

/**
 * One request's session as the lifecycle holds it between starting it
 * and finalising it: what the request's cookie led to, the values and
 * the identity the request works on, the lock it holds, and how far
 * finalising has got.
 *
 * It is the only place the hash of the request's ID is held, inside the
 * identity's loaded record, and it is never handed to application code.
 */
export class StartedSession
{
    public static readonly displayName: string = "StartedSession";

    private currentFinalisation: SessionFinalisation = { stage: "pending" };

    private currentLock: SessionHeldLock = { state: "not-held" };

    public constructor(
        public readonly loading: SessionLoading,
        public readonly state: SessionState,
        public readonly identity: SessionIdentity,
        public readonly session: RequestSession,
        public readonly client: SessionClient
    ) {}

    public get finalisation(): SessionFinalisation
    {
        return this.currentFinalisation;
    }

    public recordFinalised(cookie: SessionCookieChange, storedState: SessionStoredState): void
    {
        this.currentFinalisation = { stage: "finalised", cookie: cookie, storedState: storedState };
    }

    public recordSaveFailed(): void
    {
        this.currentFinalisation = { stage: "save-failed" };
    }

    /** The session lock this request holds, or that it holds none. */
    public get lock(): SessionHeldLock
    {
        return this.currentLock;
    }

    public recordLockHeld(heldLock: Extract<SessionHeldLock, { state: "held" }>): void
    {
        this.currentLock = heldLock;
    }

    public recordLockReleased(): void
    {
        this.currentLock = { state: "not-held" };
    }
}
