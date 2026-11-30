import type { AuthLifecycle } from "@voltis/modules/Auth/AuthLifecycle";
import { SignInMethod } from "@voltis/modules/Auth/Enums/SignInMethod";
import { UserSignedInEvent } from "@voltis/modules/Auth/Events/UserSignedInEvent";
import { UserSignedOutEvent } from "@voltis/modules/Auth/Events/UserSignedOutEvent";
import type { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import type { SessionFinaliseReport } from "@voltis/modules/Session/Types/SessionFinaliseReport";

/**
 * Reports a sign-in and a sign-out, from the one place where both are
 * known to stand: the end of the session's own save. It compares who
 * the session belonged to when the request began with who it belongs to
 * now, and dispatches `UserSignedOutEvent` and `UserSignedInEvent` for
 * the change.
 *
 * - **Nothing is reported for a session that was not saved.** A save
 *   that changed nothing, and one another request superseded, report
 *   nothing: nobody was signed in or out by this request.
 * - **A change made through `context.session` itself is reported too,**
 *   as a `direct` sign-in, since the session is what is compared.
 * - **Signing in over another user's session reports both:** the first
 *   user signed out, then the second signed in.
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

        const { userIdAtStart, userIdNow } = finalised;

        if (String(userIdAtStart) === String(userIdNow))
        {
            return;
        }

        if (userIdAtStart !== null)
        {
            await this.frameworkEvents.dispatch(new UserSignedOutEvent(userIdAtStart, finalised.loadedSessionId));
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
}
