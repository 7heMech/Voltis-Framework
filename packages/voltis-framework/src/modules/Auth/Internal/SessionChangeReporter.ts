import type { AuthLifecycle } from "@voltis/modules/Auth/AuthLifecycle";
import { ImpersonationEndReason } from "@voltis/modules/Auth/Enums/ImpersonationEndReason";
import { SignInMethod } from "@voltis/modules/Auth/Enums/SignInMethod";
import { SignOutReason } from "@voltis/modules/Auth/Enums/SignOutReason";
import { ImpersonationEndedEvent } from "@voltis/modules/Auth/Events/ImpersonationEndedEvent";
import { ImpersonationStartedEvent } from "@voltis/modules/Auth/Events/ImpersonationStartedEvent";
import { UserSignedInEvent } from "@voltis/modules/Auth/Events/UserSignedInEvent";
import { UserSignedOutEvent } from "@voltis/modules/Auth/Events/UserSignedOutEvent";
import type { ImpersonationChange } from "@voltis/modules/Auth/Types/ImpersonationChange";
import type { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { SessionFinaliseReport } from "@voltis/modules/Session/Types/SessionFinaliseReport";

/**
 * Reports a sign-in, a sign-out, and the start and the end of signing
 * in as another user, from the one place where each is known to stand:
 * the end of the session's own save.
 *
 * For a sign-in and a sign-out it compares who the session belonged to
 * when the request began with who it belongs to now, and dispatches
 * `UserSignedOutEvent` and `UserSignedInEvent` for the change. For an
 * impersonation it compares what the session recorded when the request
 * began with what it records now, and dispatches
 * `ImpersonationEndedEvent` and `ImpersonationStartedEvent`, each also
 * recorded on the `Auth` channel.
 *
 * - **Nothing is reported for a session that was not saved.** A save
 *   that changed nothing, and one another request superseded, report
 *   nothing: nothing this request did to the session stands.
 * - **A change made through `context.session` itself is reported too,**
 *   as a `direct` sign-in or sign-out, since the session is what is
 *   compared.
 * - **Signing in over another user's session reports both:** the first
 *   user signed out, then the second signed in.
 * - **An impersonation changes no sign-in.** The session stays the
 *   impersonator's own, so starting and stopping one dispatch neither
 *   sign-in event. One that ends because its session ended is reported
 *   as ended, beside the sign-out.
 */
export class SessionChangeReporter
{
    public static readonly displayName: string = "SessionChangeReporter";

    public constructor(
        private readonly lifecycle: AuthLifecycle,
        private readonly frameworkEvents: FrameworkEventDispatcher
    ) {}

    public async report(finalised: SessionFinaliseReport): Promise<void>
    {
        if (finalised.save !== "saved" && finalised.save !== "ended")
        {
            return;
        }

        await this.reportImpersonationChange(finalised);
        await this.reportSignInChange(finalised);
    }

    private async reportSignInChange(finalised: SessionFinaliseReport): Promise<void>
    {
        const { userIdAtStart, userIdNow } = finalised;

        if (String(userIdAtStart) === String(userIdNow))
        {
            return;
        }

        if (userIdAtStart !== null)
        {
            await this.frameworkEvents.dispatch(new UserSignedOutEvent(
                userIdAtStart,
                finalised.loadedSessionId,
                this.lifecycle.signOutReasonOf(finalised.context) ?? SignOutReason.Direct
            ));
        }

        if (userIdNow !== null)
        {
            await this.frameworkEvents.dispatch(new UserSignedInEvent(
                userIdNow,
                this.lifecycle.signInMethodOf(finalised.context) ?? SignInMethod.Direct,
                finalised.storedSessionId
            ));
        }
    }

    private async reportImpersonationChange(finalised: SessionFinaliseReport): Promise<void>
    {
        const { ended, started } = this.impersonationChangeOf(finalised);

        if (ended !== null)
        {
            log().channel("Auth").info("A user stopped being signed in as another user.", {
                impersonatorId: ended.impersonation.impersonatorId,
                userId: ended.impersonation.userId,
                endedBecause: ended.reason,
                sessionId: finalised.loadedSessionId,
            });

            await this.frameworkEvents.dispatch(new ImpersonationEndedEvent(
                ended.impersonation.impersonatorId,
                ended.impersonation.userId,
                ended.reason,
                finalised.loadedSessionId
            ));
        }

        if (started !== null)
        {
            log().channel("Auth").info("A user was signed in as another user.", {
                impersonatorId: started.impersonation.impersonatorId,
                userId: started.impersonation.userId,
                reason: started.reason,
                readOnly: started.impersonation.isReadOnly,
                maxDurationMs: started.impersonation.maxDurationMs,
                sessionId: finalised.storedSessionId,
            });

            await this.frameworkEvents.dispatch(new ImpersonationStartedEvent(
                started.impersonation.impersonatorId,
                started.impersonation.userId,
                started.reason,
                started.impersonation.isReadOnly,
                started.impersonation.maxDurationMs,
                finalised.storedSessionId
            ));
        }
    }

    /**
     * Works out which impersonation events this request's save calls
     * for: an impersonation that ended, one that started, both, or
     * neither. It compares what the session recorded when the request
     * began with what it records now.
     *
     * `RequestAuth` knows of every change made through `context.auth`,
     * and answers for those. The one case it can miss is a session
     * that now has no user: the app may have invalidated the session
     * through `context.session` itself, which removes the record while
     * `RequestAuth` still holds it in memory. So for a session with no
     * user, an impersonation recorded when the request began is
     * reported as ended with its session, and none as started.
     */
    private impersonationChangeOf(finalised: SessionFinaliseReport): ImpersonationChange
    {
        const requestAuth = this.lifecycle.startedAuthOf(finalised.context);

        if (requestAuth === null)
        {
            return { ended: null, started: null };
        }

        const change = requestAuth.impersonationChange();

        if (finalised.userIdNow !== null)
        {
            return change;
        }

        const impersonationAtStart = requestAuth.impersonationRecordedAtStart();

        return {
            ended: impersonationAtStart === null
                ? null
                : { impersonation: impersonationAtStart, reason: change.ended === null ? ImpersonationEndReason.SessionEnded : change.ended.reason },
            started: null,
        };
    }
}
