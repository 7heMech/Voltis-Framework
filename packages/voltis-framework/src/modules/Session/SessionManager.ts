import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import { UserAgentDescriber } from "@voltis/modules/Session/Devices/UserAgentDescriber";
import type { SessionTableInstaller } from "@voltis/modules/Session/Drivers/Database/SessionTableInstaller";
import { SessionsRevokedEvent } from "@voltis/modules/Session/Events/SessionsRevokedEvent";
import type { SessionDriverSource } from "@voltis/modules/Session/Internal/SessionDriverSource";
import { SessionIdentifiers } from "@voltis/modules/Session/Internal/SessionIdentifiers";
import type { SessionSettings } from "@voltis/modules/Session/SessionSettings";
import type { SessionRecord } from "@voltis/modules/Session/Types/SessionRecord";
import type { SessionRevocation } from "@voltis/modules/Session/Types/SessionRevocation";
import type { SessionRevocationScope } from "@voltis/modules/Session/Types/SessionRevocationScope";
import type { SessionSummary } from "@voltis/modules/Session/Types/SessionSummary";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * The session store as code outside a request reaches it: a job, a
 * command, or a controller managing a user's devices. It works with
 * `session.enabled` off too, on a table that exists.
 *
 * Every revocation deletes rows at once, so each session it covers stops
 * working on its next request, and a request of that session already
 * running cannot store it again. One that deleted at least one session
 * dispatches `SessionsRevokedEvent` once its statement has run; one that
 * found none dispatches nothing.
 *
 * No write here runs inside a database transaction, on any connection:
 * one that joined a transaction would roll back with it after its event
 * had gone out, and one on another connection could wait for ever on a
 * row that transaction holds. Each refuses with
 * `SessionInTransactionError`; call it from `afterCommit()` instead.
 *
 * A user id that does not fit `session.userIdType` is refused with
 * `SessionUserIdError`. A session id that is not a uuid names no session,
 * so it finds nothing and reaches no SQL: a controller can hand on an id
 * taken from a request as it is.
 */
export class SessionManager
{
    public static readonly displayName: string = "SessionManager";

    public constructor(
        private readonly settings: SessionSettings,
        private readonly driverSource: SessionDriverSource,
        private readonly frameworkEvents: FrameworkEventDispatcher
    ) {}

    /** Whether `session.enabled` is on. */
    public get isEnabled(): boolean
    {
        return this.settings.isEnabled;
    }

    /**
     * A user's sessions that have not expired, the most recently used
     * first: one per device or browser the user is signed in on.
     */
    public async listForUser(userId: SessionUserId): Promise<readonly SessionSummary[]>
    {
        SessionIdentifiers.requireUserId(userId, this.settings.userIdType);

        const now = Clock.now();
        const records = await (await this.driverSource.driver()).listForUser(userId, now, this.idleSince(now));

        return records.map((record) => SessionManager.summaryOf(record));
    }

    /**
     * Revokes one session, only when it belongs to `userId`: what a "sign
     * out this device" button calls, so a user can never sign out a device
     * of someone else's, whatever id the request carries.
     */
    public async revokeForUser(userId: SessionUserId, sessionId: string): Promise<SessionRevocation>
    {
        SessionIdentifiers.requireUserId(userId, this.settings.userIdType);
        await this.driverSource.requireOutsideTransaction("revoke a user's session");

        if (SessionIdentifiers.isSessionId(sessionId) === false)
        {
            return { outcome: "not-found" };
        }

        const revokedCount = await (await this.driverSource.driver()).deleteByIdForUser(sessionId, userId);

        await this.reportRevoked({ kind: "one-session", sessionId: sessionId }, revokedCount);

        return SessionManager.revocationOf(revokedCount);
    }

    /** Revokes one session, whoever it belongs to: for an administrator or a job. */
    public async revoke(sessionId: string): Promise<SessionRevocation>
    {
        await this.driverSource.requireOutsideTransaction("revoke a session");

        if (SessionIdentifiers.isSessionId(sessionId) === false)
        {
            return { outcome: "not-found" };
        }

        const revokedCount = await (await this.driverSource.driver()).deleteById(sessionId);

        await this.reportRevoked({ kind: "one-session", sessionId: sessionId }, revokedCount);

        return SessionManager.revocationOf(revokedCount);
    }

    /**
     * Revokes every session of a user, signing them out everywhere, and
     * answers how many it revoked. `except` spares one session, such as
     * the request's own (`context.session.id`); an id that is not a uuid
     * names no session, so it spares none.
     */
    public async revokeAllForUser(userId: SessionUserId, options?: { readonly except?: string | null }): Promise<number>
    {
        SessionIdentifiers.requireUserId(userId, this.settings.userIdType);
        await this.driverSource.requireOutsideTransaction("revoke a user's sessions");

        const exceptSessionId = options?.except;
        const sparedSessionId = SessionIdentifiers.isSessionId(exceptSessionId) ? exceptSessionId : null;
        const revokedCount = await (await this.driverSource.driver()).deleteForUser(userId, sparedSessionId);

        await this.reportRevoked({ kind: "user", userId: userId, sparedSessionId: sparedSessionId }, revokedCount);

        return revokedCount;
    }

    /**
     * Revokes every session in the store, every user's and every guest's,
     * signing everyone out, and answers how many it revoked.
     */
    public async revokeEverySession(): Promise<number>
    {
        await this.driverSource.requireOutsideTransaction("revoke every session");

        const revokedCount = await (await this.driverSource.driver()).deleteEverySession();

        await this.reportRevoked({ kind: "everyone" }, revokedCount);

        return revokedCount;
    }

    /**
     * Deletes the sessions past their absolute deadline or unused for longer
     * than `session.idleTimeout`, a chunk at a time, and answers how many it
     * deleted. `shouldStop` is asked between chunks; what a stopped prune
     * leaves, the next one deletes. An expired session never loads, so a
     * prune only frees space: it dispatches no event.
     */
    public async pruneExpired(shouldStop: () => boolean = () => false): Promise<number>
    {
        await this.driverSource.requireOutsideTransaction("prune expired sessions");

        const now = Clock.now();

        return await (await this.driverSource.driver()).deleteExpired(now, this.idleSince(now), shouldStop);
    }

    /** The installer `session:install-table` runs, over the configured table and connection. */
    public async tableInstaller(): Promise<SessionTableInstaller>
    {
        return await this.driverSource.tableInstaller();
    }

    /** The earliest last activity that still counts as in use at `now`. */
    private idleSince(now: Instant): Instant
    {
        return now.minus(Duration.ofMilliseconds(this.settings.idleTimeoutMs));
    }

    /** Reports a revocation that deleted at least one session; one that found none has nothing to report. */
    private async reportRevoked(scope: SessionRevocationScope, revokedCount: number): Promise<void>
    {
        if (revokedCount === 0)
        {
            return;
        }

        await this.frameworkEvents.dispatch(new SessionsRevokedEvent(scope, revokedCount));
    }

    private static revocationOf(revokedCount: number): SessionRevocation
    {
        return revokedCount > 0 ? { outcome: "revoked" } : { outcome: "not-found" };
    }

    private static summaryOf(record: SessionRecord): SessionSummary
    {
        return {
            id: record.id,
            ipAddress: record.ipAddress,
            userAgent: record.userAgent,
            device: UserAgentDescriber.describe(record.userAgent),
            createdAt: record.createdAt,
            lastActivityAt: record.lastActivityAt,
            expiresAt: record.expiresAt,
        };
    }
}
