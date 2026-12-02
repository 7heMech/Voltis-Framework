import type { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { SessionsRevokedEvent } from "@voltis/modules/Session/Events/SessionsRevokedEvent";
import type { SessionRevocationListener } from "@voltis/modules/Session/Types/SessionRevocationListener";
import type { SessionRevocationScope } from "@voltis/modules/Session/Types/SessionRevocationScope";

/**
 * Reports every revocation of stored sessions, from the one place they
 * all pass: the session manager's revocations and a request's
 * `session.revokeOthers()` both call it once their statement has run.
 *
 * - **Listeners are told what the revocation covered, whatever it
 *   deleted.** A revocation that found no row still names sessions that
 *   are not stored, which is what a listener acts on: the Auth module
 *   ends the open streams of the sessions covered.
 * - **`SessionsRevokedEvent` is dispatched only when a session was
 *   deleted,** after the listeners have been told.
 * - **A listener that throws is logged, and neither stops the others
 *   nor the event,** since the rows are already deleted.
 *
 * One reporter exists for the process. Another framework module
 * resolves it from the container and adds its listener in its `boot()`.
 */
export class SessionRevocationReporter
{
    public static readonly displayName: string = "SessionRevocationReporter";

    private readonly listeners: SessionRevocationListener[] = [];

    public constructor(private readonly frameworkEvents: FrameworkEventDispatcher) {}

    public addListener(listener: SessionRevocationListener): void
    {
        this.listeners.push(listener);
    }

    /** Tells the listeners which sessions were covered, then dispatches the event when any was deleted. */
    public async report(scope: SessionRevocationScope, revokedCount: number): Promise<void>
    {
        for (const tellListener of this.listeners)
        {
            try
            {
                await tellListener(scope);
            }
            catch (listenerFailure)
            {
                log().channel("Session").error(
                    "A listener told of a revocation of sessions threw. The sessions are already deleted, and the " +
                    "other listeners and the revocation's event go on. What the listener does for the sessions " +
                    "covered, such as ending their open streams, may not have happened.",
                    {
                        scope: scope.kind,
                        error: ThrownValueDescriber.messageOf(listenerFailure),
                        stack: ThrownValueDescriber.stackOf(listenerFailure),
                    }
                );
            }
        }

        if (revokedCount > 0)
        {
            await this.frameworkEvents.dispatch(new SessionsRevokedEvent(scope, revokedCount));
        }
    }
}
