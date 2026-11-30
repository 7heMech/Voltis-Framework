import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { SessionManager } from "@voltis/modules/Session/SessionManager";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * Signs a user out everywhere, for the Auth module: every session of
 * theirs is deleted from the store. It reaches the session manager
 * through the container when it is first needed, and does nothing in an
 * app that keeps no sessions.
 */
export class UserSessionRevoker
{
    public static readonly displayName: string = "UserSessionRevoker";

    public constructor(
        private readonly container: ServiceContainer,
        private readonly areSessionsEnabled: boolean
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
}
