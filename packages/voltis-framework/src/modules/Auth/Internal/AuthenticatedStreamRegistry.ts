import { AsyncLocalStorage } from "node:async_hooks";

import type { ConfiguredAuth } from "@voltis/modules/Auth/Internal/ConfiguredAuth";
import { EstablishedSessionStamp } from "@voltis/modules/Auth/Internal/EstablishedSessionStamp";
import type { ImpersonationRuleCheck } from "@voltis/modules/Auth/Internal/ImpersonationRuleCheck";
import { ImpersonationState } from "@voltis/modules/Auth/Internal/ImpersonationState";
import { UserSnapshot } from "@voltis/modules/Auth/Internal/UserSnapshot";
import type { UsersTable } from "@voltis/modules/Auth/Internal/UsersTable";
import type { RequestAuth } from "@voltis/modules/Auth/RequestAuth";
import type { ActiveImpersonation } from "@voltis/modules/Auth/Types/ActiveImpersonation";
import type { AuthenticatedStream } from "@voltis/modules/Auth/Types/AuthenticatedStream";
import type { StreamSessionCheck } from "@voltis/modules/Auth/Types/StreamSessionCheck";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import { StoredSessionReader } from "@voltis/modules/Session/Internal/StoredSessionReader";
import type { SessionFinaliseReport } from "@voltis/modules/Session/Types/SessionFinaliseReport";
import type { StoredFrameworkValue } from "@voltis/modules/Session/Types/StoredFrameworkValue";
import type { SessionRevocationScope } from "@voltis/modules/Session/Types/SessionRevocationScope";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * The open streamed responses of signed-in requests, in this server
 * process, and what ends each one when its user should no longer be
 * receiving it.
 *
 * A request is judged by the loader every time it is made. A stream is
 * one request that stays open, and makes no further request to be
 * judged by, so it is registered here as its request's session is
 * saved and held to the same checks for as long as it stays open.
 *
 * - **Ended at once, in this process,** when a request's save deletes
 *   the stream's session, when an impersonation the stream was opened
 *   under stops or ends, when its user is deleted, and when a
 *   revocation covers its session.
 * - **Rechecked on a timer,** every `auth.streams.recheckInterval`, for
 *   what another process did, or a deletion that failed left behind.
 *   Each turn ends a stream whose impersonation has passed its time
 *   limit, whose session is no longer stored for the same user, whose
 *   user has no row, or whose user's sessions-invalidated stamp is
 *   neither the one the stream was registered under nor the one its
 *   own session now holds. A stream opened while signed in as another
 *   user is also ended when its session no longer records that
 *   impersonation, when the other user has no row, and when the app's
 *   rule no longer answers `true`.
 * - **A stream is ended as its own request.** The registry calls the
 *   stream from an async context captured when it was built, which
 *   holds nothing of any request, and the stream re-enters the context
 *   of its own. Nothing of the request that caused an ending is in
 *   reach of the stream's teardown.
 * - **A turn that cannot read fails closed.** A failed read is logged
 *   as a warning, and after three failed turns in a row every
 *   registered stream is ended.
 * - **A guest's stream is never registered,** and never ended here.
 *
 * It holds streams, and nothing a request can reach: no user's row is
 * kept between turns. Every open request, a guest's stream among them,
 * is also tracked by the HTTP server for its shutdown drain; this
 * registry is the Auth module's own, for the rules above.
 */
export class AuthenticatedStreamRegistry
{
    public static readonly displayName: string = "AuthenticatedStreamRegistry";

    /** How many turns in a row may fail before every registered stream is ended. */
    private static readonly FAILED_TURNS_BEFORE_EVERY_STREAM_IS_ENDED: number = 3;

    private readonly streams: Set<AuthenticatedStream> = new Set();

    /**
     * Runs a callback in the async context that was current when the
     * registry was built, as the module registered: no request's scope
     * frame, and no request's log fields.
     */
    private readonly runOutsideAnyRequest: <CallbackReturn>(callback: () => CallbackReturn) => CallbackReturn;

    private recheckTimer: ReturnType<typeof setTimeout> | null = null;

    private failedTurnsInARow: number = 0;

    public constructor(
        private readonly configuredAuth: ConfiguredAuth,
        private readonly impersonationRuleCheck: ImpersonationRuleCheck,
        private readonly container: ServiceContainer,
        private readonly recheckIntervalMs: number | null
    )
    {
        this.runOutsideAnyRequest = AsyncLocalStorage.snapshot();
    }

    /** How many streams are registered. */
    public get openStreamCount(): number
    {
        return this.streams.size;
    }

    /**
     * Told how each request's session was saved, once it has been. It
     * ends the streams that save ended the session of, or the
     * impersonation of, then registers the request's own stream when
     * the request was signed in and its response streams.
     */
    public async noteSessionSaved(finalised: SessionFinaliseReport, requestAuth: RequestAuth | null): Promise<void>
    {
        if (finalised.endedSessionId !== null)
        {
            this.endStreamsOfSession(finalised.endedSessionId);
        }

        const saveStands = finalised.save === "saved" || finalised.save === "ended";

        if (requestAuth !== null && saveStands && finalised.loadedSessionId !== null && requestAuth.impersonationChange().ended !== null)
        {
            this.endImpersonatingStreamsOfSession(finalised.loadedSessionId);
        }

        if (requestAuth !== null)
        {
            await this.registerStreamOf(finalised, requestAuth);
        }
    }

    /** Ends the streams of every session a revocation covered. */
    public endStreamsCoveredBy(scope: SessionRevocationScope): void
    {
        switch (scope.kind)
        {
            case "one-session":
                this.endStreamsOfSession(scope.sessionId);

                return;
            case "user":
                this.endStreamsWhere((stream) =>
                    AuthenticatedStreamRegistry.isSameUserId(stream.sessionUserId, scope.userId)
                    && AuthenticatedStreamRegistry.isSameSessionId(stream.sessionId, scope.sparedSessionId) === false);

                return;
            case "everyone":
                this.endStreamsWhere(() => true);

                return;
        }
    }

    /**
     * Ends every stream that acts as `userId`: one opened on a session
     * of theirs, and one opened by a user signed in as them. Called
     * once the user's row has been deleted.
     */
    public endStreamsActingAs(userId: SessionUserId): void
    {
        this.endStreamsWhere((stream) =>
            AuthenticatedStreamRegistry.isSameUserId(stream.sessionUserId, userId)
            || (stream.impersonation !== null && AuthenticatedStreamRegistry.isSameUserId(stream.impersonation.userId, userId)));
    }

    /**
     * One turn of the recheck: holds every registered stream to what a
     * request of its session would be held to now, and ends the ones
     * that fail. The timer calls it. A read that fails rejects, and
     * leaves the streams it had not yet judged registered.
     */
    public async recheck(): Promise<void>
    {
        const now = Clock.now();

        this.endStreamsWhere((stream) => stream.impersonation !== null && now.isBefore(stream.impersonation.endsAt) === false);

        if (this.streams.size === 0)
        {
            return;
        }

        const usersTable = this.configuredAuth.usersTable("The recheck of open streams");
        const storedSessions = await this.storedSessionReader();

        await this.endStreamsOfSessionsNoLongerStored(storedSessions);
        await this.endStreamsOfUsersNoLongerSignedIn(usersTable, storedSessions);
        await this.endStreamsOfImpersonationsNoLongerAllowed(usersTable, storedSessions);
    }

    /** Forgets every stream and stops the timer, as the module shuts down: the server ends the streams themselves. */
    public clear(): void
    {
        this.streams.clear();
        this.stopRecheckTimer();
        this.failedTurnsInARow = 0;
    }

    /**
     * Registers the stream of a signed-in request, or ends it at once
     * when its session did not come through the request's save as the
     * same user's: the save was superseded, the session ended, or the
     * store no longer holds it for that user. A stream whose session
     * cannot be read is ended too, and that is logged: a stream that
     * cannot be checked is not left open unregistered.
     *
     * A request that began with a user and has none by its save (it
     * signed its session out, or the loader did) is ended at once when
     * that save deleted the session's row, though no standing is left to
     * register it under: the stream was opened for a session that is
     * gone. A guest's stream is not tracked.
     */
    private async registerStreamOf(finalised: SessionFinaliseReport, requestAuth: RequestAuth): Promise<void>
    {
        const engine = finalised.context.response.streamedBodyEngine;
        const standing = requestAuth.sessionStanding();

        if (engine === null || engine.isEnded)
        {
            return;
        }

        if (standing === null)
        {
            if (finalised.userIdAtStart !== null && finalised.endedSessionId !== null)
            {
                this.endEngine(engine, { sessionId: finalised.endedSessionId, userId: finalised.userIdAtStart });
            }

            return;
        }

        const storedSessionId = finalised.storedSessionId;
        const sessionCameThrough = finalised.userIdNow !== null && (finalised.save === "saved" || finalised.save === "unchanged");

        if (storedSessionId === null || sessionCameThrough === false)
        {
            this.endEngine(engine, { sessionId: finalised.loadedSessionId, userId: standing.sessionUserId });

            return;
        }

        const stream: AuthenticatedStream = {
            engine: engine,
            sessionId: storedSessionId,
            sessionUserId: standing.sessionUserId,
            establishedStamp: standing.establishedStamp,
            impersonation: standing.impersonation,
        };

        const sessionCheck = await this.checkStoredSession(stream);

        if (sessionCheck.outcome !== "stored")
        {
            this.endStream(stream);

            if (sessionCheck.outcome === "unreadable")
            {
                log().channel("Auth").error(
                    "A signed-in request's streamed response was ended as it began, because its session could not be read " +
                    "to check that it is still stored for the same user.",
                    {
                        sessionId: stream.sessionId,
                        userId: stream.sessionUserId,
                        error: ThrownValueDescriber.messageOf(sessionCheck.readFailure),
                        stack: ThrownValueDescriber.stackOf(sessionCheck.readFailure),
                    }
                );
            }

            return;
        }

        this.streams.add(stream);
        engine.onRequestSettled(() =>
        {
            this.forgetStream(stream);
        });
        
        this.armRecheckTimer();
    }

    /**
     * Checks whether the store still holds the stream's session, live,
     * for the stream's user, and answers what it found. A read that
     * fails is answered as `unreadable`, with what it threw, for the
     * caller to end the stream and log.
     */
    private async checkStoredSession(stream: AuthenticatedStream): Promise<StreamSessionCheck>
    {
        let liveOwners: ReadonlyMap<string, SessionUserId | null>;

        try
        {
            liveOwners = await (await this.storedSessionReader()).liveOwnersOf([stream.sessionId]);
        }
        catch (readFailure)
        {
            return { outcome: "unreadable", readFailure: readFailure };
        }

        const storedUserId = liveOwners.get(stream.sessionId);

        return storedUserId !== undefined && storedUserId !== null && AuthenticatedStreamRegistry.isSameUserId(storedUserId, stream.sessionUserId)
            ? { outcome: "stored" }
            : { outcome: "not-stored" };
    }

    private async endStreamsOfSessionsNoLongerStored(storedSessions: StoredSessionReader): Promise<void>
    {
        const liveOwners = await storedSessions.liveOwnersOf(this.sessionIdsOf(this.streams));

        this.endStreamsWhere((stream) =>
        {
            const storedUserId = liveOwners.get(stream.sessionId);

            return storedUserId === undefined
                || storedUserId === null
                || AuthenticatedStreamRegistry.isSameUserId(storedUserId, stream.sessionUserId) === false;
        });
    }

    /**
     * Ends a stream whose user has no row, and one whose user's
     * sessions-invalidated stamp is neither the one the stream was
     * registered under nor the one its own session now holds. A change
     * of password keeps the session it is called on and gives it the
     * user's new stamp, so a stream on that session goes on, and is
     * judged by the new stamp from then on.
     */
    private async endStreamsOfUsersNoLongerSignedIn(usersTable: UsersTable, storedSessions: StoredSessionReader): Promise<void>
    {
        if (this.streams.size === 0)
        {
            return;
        }

        const stampsByUserId = await usersTable.stampsOfLiveUsers([...this.streams].map((stream) => stream.sessionUserId));

        // A user with no row has no stamp here, so their streams are
        // among these too, and are ended below.
        const streamsUnderAnotherStamp = [...this.streams].filter(
            (stream) => stampsByUserId.get(String(stream.sessionUserId)) !== stream.establishedStamp
        );

        if (streamsUnderAnotherStamp.length === 0)
        {
            return;
        }

        const storedStamps = await storedSessions.frameworkValueOf(
            this.sessionIdsOf(streamsUnderAnotherStamp),
            SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP
        );

        for (const stream of streamsUnderAnotherStamp)
        {
            const usersStamp = stampsByUserId.get(String(stream.sessionUserId));
            const sessionsStamp = EstablishedSessionStamp.readingOf(AuthenticatedStreamRegistry.heldValueOf(storedStamps.get(stream.sessionId)));

            // The user's stamp changed since the stream was registered, or
            // the user has no row. When the stream's own session holds the
            // user's new stamp, it is the session that changed the
            // password, which the change kept: the stream goes on, and
            // later turns compare against the new stamp. Any other session
            // was signed out by the change, or its user is gone, so its
            // stream is ended.
            if (usersStamp !== undefined && sessionsStamp.state === "held" && sessionsStamp.stamp === usersStamp)
            {
                stream.establishedStamp = usersStamp;
            }
            else
            {
                this.endStream(stream);
            }
        }
    }

    /**
     * Ends a stream opened while signed in as another user when its
     * session no longer records that impersonation, when either user
     * has no row, and when the app's rule, asked again with both users
     * as just read, does not answer `true`.
     */
    private async endStreamsOfImpersonationsNoLongerAllowed(usersTable: UsersTable, storedSessions: StoredSessionReader): Promise<void>
    {
        const impersonatingStreams = [...this.streams].filter((stream) => stream.impersonation !== null);

        if (impersonatingStreams.length === 0)
        {
            return;
        }

        const isUserId = (candidate: unknown): candidate is SessionUserId => usersTable.isReadableId(candidate);
        const storedRecords = await storedSessions.frameworkValueOf(
            this.sessionIdsOf(impersonatingStreams),
            SessionFrameworkKeys.AUTH_IMPERSONATION
        );

        for (const stream of impersonatingStreams)
        {
            const impersonation = stream.impersonation;
            const storedRecord = ImpersonationState.readingOf(AuthenticatedStreamRegistry.heldValueOf(storedRecords.get(stream.sessionId)), isUserId);
            const isStillRecorded = impersonation !== null
                && storedRecord.state === "held"
                && AuthenticatedStreamRegistry.isSameImpersonation(storedRecord.impersonation, impersonation);

            if (impersonation === null || isStillRecorded === false || await this.isStillAllowed(usersTable, impersonation) === false)
            {
                this.endStream(stream);
            }
        }
    }

    private async isStillAllowed(usersTable: UsersTable, impersonation: ActiveImpersonation): Promise<boolean>
    {
        const impersonatorRow = await usersTable.findById(impersonation.impersonatorId);
        const targetRow = await usersTable.findById(impersonation.userId);

        if (impersonatorRow === null || targetRow === null)
        {
            return false;
        }

        return await this.impersonationRuleCheck.allows(
            { id: impersonation.impersonatorId, user: UserSnapshot.of(impersonatorRow) },
            { id: impersonation.userId, user: UserSnapshot.of(targetRow) }
        );
    }

    private endStreamsOfSession(sessionId: string): void
    {
        this.endStreamsWhere((stream) => AuthenticatedStreamRegistry.isSameSessionId(stream.sessionId, sessionId));
    }

    private endImpersonatingStreamsOfSession(sessionId: string): void
    {
        this.endStreamsWhere((stream) => stream.impersonation !== null && AuthenticatedStreamRegistry.isSameSessionId(stream.sessionId, sessionId));
    }

    private endStreamsWhere(mustEnd: (stream: AuthenticatedStream) => boolean): void
    {
        for (const stream of [...this.streams])
        {
            if (mustEnd(stream))
            {
                this.endStream(stream);
            }
        }
    }

    /**
     * Ends one stream, from the registry's own async context: the
     * stream then runs its teardown in the context of its own request.
     * One that fails to end is logged, and does not stop the others.
     */
    private endStream(stream: AuthenticatedStream): void
    {
        this.forgetStream(stream);
        this.endEngine(stream.engine, { sessionId: stream.sessionId, userId: stream.sessionUserId });
    }

    private endEngine(
        engine: AuthenticatedStream["engine"],
        streamOf: { readonly sessionId: string | null; readonly userId: SessionUserId }
    ): void
    {
        try
        {
            this.runOutsideAnyRequest(() =>
            {
                engine.endForSessionEnd();
            });
        }
        catch (endingFailure)
        {
            // The ending marks the stream ended before anything else it
            // does, so whether that happened says how far it got.
            const wasMarkedEnded = engine.isEnded;

            log().channel("Auth").error(
                wasMarkedEnded
                    ? "A streamed response's ending failed part-way after its session ended. The stream is marked ended, " +
                        "so nothing more is written to it, but its connection may stay open until its client disconnects " +
                        "or the server shuts down."
                    : "A streamed response could not be ended after its session ended, and is still open: its producer " +
                        "goes on writing to it until its client disconnects or the server shuts down.",
                {
                    sessionId: streamOf.sessionId,
                    userId: streamOf.userId,
                    wasMarkedEnded: wasMarkedEnded,
                    error: ThrownValueDescriber.messageOf(endingFailure),
                    stack: ThrownValueDescriber.stackOf(endingFailure),
                }
            );
        }
    }

    private forgetStream(stream: AuthenticatedStream): void
    {
        this.streams.delete(stream);

        if (this.streams.size === 0)
        {
            this.stopRecheckTimer();
        }
    }

    /**
     * Arms the timer for the next turn, when there is a stream to check
     * and no turn is already due. It is armed from the registry's own
     * async context, so a turn runs with nothing of the request whose
     * stream armed it, and is unref'd, so it never keeps the process
     * alive. With `auth.streams.recheckInterval` set to `null` there is
     * no timer.
     */
    private armRecheckTimer(): void
    {
        const recheckIntervalMs = this.recheckIntervalMs;

        if (recheckIntervalMs === null || this.recheckTimer !== null || this.streams.size === 0)
        {
            return;
        }

        const recheckTimer = this.runOutsideAnyRequest(() => setTimeout(() =>
        {
            void this.runRecheckTurn();
        }, recheckIntervalMs));

        recheckTimer.unref();
        this.recheckTimer = recheckTimer;
    }

    private stopRecheckTimer(): void
    {
        if (this.recheckTimer !== null)
        {
            clearTimeout(this.recheckTimer);
            this.recheckTimer = null;
        }
    }

    /** One timer turn. It never rejects: a failed turn is counted, logged, and after three in a row ends every stream. */
    private async runRecheckTurn(): Promise<void>
    {
        this.recheckTimer = null;

        try
        {
            await this.recheck();
            this.failedTurnsInARow = 0;
        }
        catch (recheckFailure)
        {
            this.failedTurnsInARow += 1;

            const failedTurnsAllowed = AuthenticatedStreamRegistry.FAILED_TURNS_BEFORE_EVERY_STREAM_IS_ENDED;
            const endsEveryStream = this.failedTurnsInARow >= failedTurnsAllowed;

            log().channel("Auth").warn(
                endsEveryStream
                    ? `The recheck of open streams has failed ${this.failedTurnsInARow} turns in a row, as many as are ` +
                        "allowed, so every open stream of a signed-in user was ended: it can no longer be told which of " +
                        "them should still be open."
                    : `The recheck of open streams failed: failed turn ${this.failedTurnsInARow} of ${failedTurnsAllowed} ` +
                        "in a row. The open streams of signed-in users were not checked this turn. It is tried again at " +
                        `the next turn, and after ${failedTurnsAllowed} failed turns in a row every one of those streams ` +
                        "is ended.",
                {
                    failedTurnsInARow: this.failedTurnsInARow,
                    failedTurnsAllowed: failedTurnsAllowed,
                    openStreams: this.streams.size,
                    error: ThrownValueDescriber.messageOf(recheckFailure),
                    stack: ThrownValueDescriber.stackOf(recheckFailure),
                }
            );

            if (endsEveryStream)
            {
                this.failedTurnsInARow = 0;
                this.endStreamsWhere(() => true);
            }
        }

        this.armRecheckTimer();
    }

    private sessionIdsOf(streams: Iterable<AuthenticatedStream>): readonly string[]
    {
        return [...new Set([...streams].map((stream) => stream.sessionId))];
    }

    /**
     * The session module's reader of stored sessions, reached through
     * the container when it is first needed. A stream is registered
     * only for a signed-in request, which only a kernel with the
     * Session module can have.
     */
    private async storedSessionReader(): Promise<StoredSessionReader>
    {
        // The container only uses this class as a lookup token and never
        // calls `new` on it; the cast bridges the strict variance on the
        // constructor signature.
        return await this.container.resolve(StoredSessionReader as unknown as ServiceConstructor<StoredSessionReader>);
    }

    /**
     * The value a stored session holds under a key, to be judged by the
     * reader of that key, or `undefined` when it holds none that can be
     * read: the session is not live, holds nothing there, or holds
     * something that cannot be decoded. Every one of those ends the
     * stream that asked.
     */
    private static heldValueOf(stored: StoredFrameworkValue | undefined): unknown
    {
        return stored !== undefined && stored.state === "held" ? stored.value : undefined;
    }

    /** Whether a stored record is the impersonation a stream was opened under: the same two users, begun at the same moment. */
    private static isSameImpersonation(stored: ActiveImpersonation, registered: ActiveImpersonation): boolean
    {
        return AuthenticatedStreamRegistry.isSameUserId(stored.impersonatorId, registered.impersonatorId)
            && AuthenticatedStreamRegistry.isSameUserId(stored.userId, registered.userId)
            && stored.startedAt.toEpochMilliseconds() === registered.startedAt.toEpochMilliseconds();
    }

    /** Whether two user ids name one user, compared as text, as a `bigint` id read from a session and from a row are. */
    private static isSameUserId(first: SessionUserId, second: SessionUserId): boolean
    {
        return String(first) === String(second);
    }

    /** A session id is a uuid, which its column matches in either case. */
    private static isSameSessionId(first: string, second: string | null): boolean
    {
        return second !== null && first.toLowerCase() === second.toLowerCase();
    }
}
