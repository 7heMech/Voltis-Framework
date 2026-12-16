import type { SessionRevocationWithEvents } from "#voltis/modules/Auth/Types/SessionRevocationWithEvents";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import type { FrameworkEventDispatcher } from "#voltis/modules/Events/FrameworkEventDispatcher";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { SessionManager } from "#voltis/modules/Session/SessionManager";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * Signs users out for the Auth module, and reports the change that
 * signed them out. It reaches the session manager through the container
 * when it is first needed, and revokes nothing in an app that keeps no
 * sessions.
 */
export class UserSessionRevoker
{
    public static readonly displayName: string = "UserSessionRevoker";

    public constructor(
        private readonly container: ServiceContainer,
        private readonly areSessionsEnabled: boolean,
        private readonly frameworkEvents: FrameworkEventDispatcher
    ) {}

    /** Deletes every session of the user, and answers how many it deleted. */
    public async revokeEverySessionOf(userId: SessionUserId): Promise<number>
    {
        // The container only uses this class as a lookup token and never
        // calls `new` on it; the cast bridges the strict variance on the
        // constructor signature.
        const sessionManagerToken = SessionManager as unknown as ServiceConstructor<SessionManager>;

        if (this.areSessionsEnabled === false || this.container.has(sessionManagerToken) === false)
        {
            return 0;
        }

        return await (await this.container.resolve(sessionManagerToken)).revokeAllForUser(userId);
    }

    /**
     * What follows a change to a user that stands, such as a new
     * password or a deleted row: the sessions it ends are revoked, then
     * its events are dispatched.
     *
     * The events go out whether or not the revocation succeeded, since
     * the change stands either way. A revocation that fails is logged as
     * an error and thrown once the events have gone out. A session it
     * missed stops working at its next request all the same, since the
     * change it missed is what the loader checks.
     */
    public async revokeThenDispatch(followUp: SessionRevocationWithEvents): Promise<void>
    {
        let revocationFailure: unknown = null;

        if (followUp.revocation.kind === "revoke")
        {
            try
            {
                await followUp.revocation.revokeSessions();
            }
            catch (caughtFailure)
            {
                revocationFailure = caughtFailure;

                log().channel("Auth").error(followUp.revocation.failureMessage, {
                    userId: followUp.userId,
                    error: ThrownValueDescriber.messageOf(caughtFailure),
                    stack: ThrownValueDescriber.stackOf(caughtFailure),
                });
            }
        }

        for (const event of followUp.events)
        {
            await this.frameworkEvents.dispatch(event);
        }

        if (revocationFailure !== null)
        {
            throw revocationFailure;
        }
    }
}
