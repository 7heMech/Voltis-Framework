import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { Clock } from "@voltis/modules/DateTime/Clock";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import type { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import type { Context } from "@voltis/modules/Http/Context";
import { CookieHeaderParser } from "@voltis/modules/Http/Cookies/CookieHeaderParser";
import { ServiceUnavailableException } from "@voltis/modules/Http/Exceptions/ServiceUnavailableException";
import { CacheHeaderGuard } from "@voltis/modules/Http/Headers/CacheHeaderGuard";
import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RequestSessionBinding } from "@voltis/modules/Http/Session/Contracts/RequestSessionBinding";
import type { RequestEnding } from "@voltis/modules/Http/Session/Types/RequestEnding";
import type { MiddlewareIdentity } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import type { ServedRoute } from "@voltis/modules/Http/Routing/Types/ServedRoute";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { SessionDriver } from "@voltis/modules/Session/Contracts/SessionDriver";
import type { SessionCookie } from "@voltis/modules/Session/Cookies/SessionCookie";
import type { CsrfOriginCheck } from "@voltis/modules/Session/Csrf/CsrfOriginCheck";
import { CsrfToken } from "@voltis/modules/Session/Csrf/CsrfToken";
import { CsrfTokenMask } from "@voltis/modules/Session/Csrf/CsrfTokenMask";
import { CsrfTokenNames } from "@voltis/modules/Session/Csrf/CsrfTokenNames";
import { RequestOrigin } from "@voltis/modules/Session/Enums/RequestOrigin";
import { SessionClosedError } from "@voltis/modules/Session/Errors/SessionClosedError";
import { SessionNotStartedError } from "@voltis/modules/Session/Errors/SessionNotStartedError";
import { SessionInvalidatedEvent } from "@voltis/modules/Session/Events/SessionInvalidatedEvent";
import { SessionRegeneratedEvent } from "@voltis/modules/Session/Events/SessionRegeneratedEvent";
import { SessionStartedEvent } from "@voltis/modules/Session/Events/SessionStartedEvent";
import { SessionUserAttachedEvent } from "@voltis/modules/Session/Events/SessionUserAttachedEvent";
import { SessionUserDetachedEvent } from "@voltis/modules/Session/Events/SessionUserDetachedEvent";
import { SessionClientReader } from "@voltis/modules/Session/Internal/SessionClientReader";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import type { SessionDriverSource } from "@voltis/modules/Session/Internal/SessionDriverSource";
import { SessionIdentity } from "@voltis/modules/Session/Internal/SessionIdentity";
import type { SessionRevocationReporter } from "@voltis/modules/Session/Internal/SessionRevocationReporter";
import { SessionState } from "@voltis/modules/Session/Internal/SessionState";
import { SessionToken } from "@voltis/modules/Session/Internal/SessionToken";
import { SessionMiddleware } from "@voltis/modules/Session/Middleware/SessionMiddleware";
import { VerifyCsrfTokenMiddleware } from "@voltis/modules/Session/Middleware/VerifyCsrfTokenMiddleware";
import { StartedSession } from "@voltis/modules/Session/Internal/StartedSession";
import { RequestSession } from "@voltis/modules/Session/RequestSession";
import type { SessionSettings } from "@voltis/modules/Session/SessionSettings";
import type { SessionCookieChange, SessionStoredState } from "@voltis/modules/Session/Types/SessionFinalisation";
import type { SessionFinaliseListener } from "@voltis/modules/Session/Types/SessionFinaliseListener";
import type { SessionAbsenceReason, SessionLoading } from "@voltis/modules/Session/Types/SessionLoading";
import type { SessionLockOutcome } from "@voltis/modules/Session/Types/SessionLockOutcome";
import type { SessionRecord } from "@voltis/modules/Session/Types/SessionRecord";
import type { SessionSaveOutcome } from "@voltis/modules/Session/Types/SessionSaveOutcome";
import type { SessionSaveResult } from "@voltis/modules/Session/Types/SessionSaveResult";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * Runs a session through one HTTP request: `start()` loads it from the
 * request's cookie, and `finalise()` saves what the request changed and
 * queues the cookie the response must carry.
 *
 * The session middleware calls `start()`. The HTTP kernel calls
 * `finalise()` as it finalises the response, on its success and error
 * paths alike, which is why a route's handler never saves a session and
 * a thrown error does not lose one.
 *
 * The rules it keeps:
 *
 * - **Only an ID this server issued names a session.** A cookie that is
 *   missing, sent twice, undecryptable or misshapen, or that names no
 *   stored session that is still live, starts an empty session. Nothing a
 *   request sent is ever stored as an ID.
 * - **A request that sends no usable cookie runs no query.** A session's
 *   row and cookie are created by the first request that leaves a value
 *   in it, so a visitor who only reads gets neither.
 * - **One save per request.** A request's changes to a stored session,
 *   a new ID and a change of user among them, go in one statement, which
 *   applies only while the row still holds the ID the request loaded it
 *   by. A write that finds otherwise writes nothing, and nothing more is
 *   written or sent for the request. An invalidation deletes the row by
 *   its own id, whatever ID it holds by then, so a sign-out ends the
 *   session even when another request gave it a new ID meanwhile; what
 *   the request wrote afterwards is then stored as a new session, in a
 *   second statement.
 * - **A session ended over what a request read is deleted only as that
 *   request loaded it.** `invalidateUnlessReplacedOrLocked()` is how
 *   another framework module ends a session it judged out of date.
 *   Its deletion applies only while the row still holds the ID the
 *   request loaded it by and no other request holds its lock, since
 *   such a request may be changing the very thing that was judged. A
 *   deletion that finds otherwise deletes nothing, and nothing more
 *   is written or sent for the request.
 * - **The ID changes whenever the user does.** A user attached or
 *   detached is saved with a new ID in the same statement, so the ID a
 *   visitor held before signing in never names the signed-in session.
 * - **An aborted request saves nothing,** since whoever made it may never
 *   receive the cookie a save would need them to hold.
 * - **Once finalised, a request's session is closed,** and a second call
 *   for the same request saves nothing.
 * - **Events report what stands.** Each is dispatched after the save it
 *   reports, and a listener that fails changes nothing.
 * - **A response carries the session's CSRF token only to the
 *   application's own pages.** When the stored session holds a token,
 *   the response has it in the `X-CSRF-Token` header, in a new disguise,
 *   unless another site sent the request. No token is ever made for the
 *   header.
 *
 * Each request's session is kept here, keyed by its `Context`, so nothing
 * application code can reach holds the hash of the request's ID.
 */
export class SessionLifecycle implements RequestSessionBinding
{
    public static readonly displayName: string = "SessionLifecycle";

    /** How long a request waits before it first asks again for a lock another request holds. */
    private static readonly FIRST_LOCK_RETRY_PAUSE_MS: number = 25;

    /** The longest it waits between two asks: each pause is double the one before, up to this. */
    private static readonly LONGEST_LOCK_RETRY_PAUSE_MS: number = 250;

    /** The `Retry-After` a request is given when its wait for the lock runs out, in seconds. */
    private static readonly LOCK_RETRY_AFTER_SECONDS: number = 1;

    private readonly startedSessions: WeakMap<Context, StartedSession> = new WeakMap();

    private readonly finaliseListeners: SessionFinaliseListener[] = [];

    public constructor(
        private readonly settings: SessionSettings,
        private readonly driverSource: SessionDriverSource,
        private readonly cookie: SessionCookie,
        private readonly frameworkEvents: FrameworkEventDispatcher,
        private readonly originCheck: CsrfOriginCheck,
        private readonly revocationReporter: SessionRevocationReporter
    ) {}

    /**
     * Starts the request's session. With sessions turned off, or one
     * already started for the request, it does nothing. A store that cannot
     * be read fails the request: answering as though there were no session
     * would sign the visitor out, and start a new session over their own.
     */
    public async start(context: Context): Promise<void>
    {
        if (this.settings.isEnabled === false || this.startedSessions.has(context))
        {
            return;
        }

        const loading = await this.loadStoredSession(context.request);
        const loadedRecord = loading.outcome === "loaded" ? loading.record : null;
        const client = SessionClientReader.read(context.request);
        const state = new SessionState(
            loadedRecord === null ? null : loadedRecord.values,
            () => context.response.forbidSharedCaching()
        );
        const identity = new SessionIdentity(loadedRecord);
        const session = new RequestSession(state, identity, {
            neverFlashedInputNameParts: this.settings.neverFlashedInputNameParts,
            neverFlashedInputNames: this.settings.neverFlashedInputNames,
            userIdType: this.settings.userIdType,
            userAgent: client.userAgent,
            revokeOtherSessions: async (userId, sparedSessionId) => await this.revokeOtherSessions(userId, sparedSessionId),
        });
        const startedSession = new StartedSession(loading, state, identity, session, client);

        this.startedSessions.set(context, startedSession);
        this.reportIfNeverFinalised(context, startedSession);
    }

    public sessionFor(context: Context): RequestSession
    {
        const startedSession = this.startedSessions.get(context);

        if (startedSession === undefined)
        {
            throw new SessionNotStartedError(this.settings.isEnabled ? "no-session-middleware" : "sessions-disabled");
        }

        return startedSession.session;
    }

    public hasSession(context: Context): boolean
    {
        return this.startedSessions.has(context);
    }

    /**
     * Warns, as the server starts, of each route that keeps a session
     * and checks no CSRF token on a method that can change something:
     * a page on another site could then make a visitor's browser send
     * that request with the visitor's own session. The web group runs
     * both middleware, so a route in it is never named. With sessions
     * turned off there is no session to protect, and nothing is said.
     */
    public checkBeforeServing(servedRoutes: readonly ServedRoute[]): void
    {
        if (this.settings.isEnabled === false)
        {
            return;
        }

        // The container only uses these classes as lookup tokens; the
        // casts bridge the strict variance on the constructor signatures.
        const sessionIdentity = SessionMiddleware as unknown as MiddlewareIdentity;
        const csrfCheckIdentity = VerifyCsrfTokenMiddleware as unknown as MiddlewareIdentity;
        const unprotectedRoutes = servedRoutes.filter((servedRoute) => VerifyCsrfTokenMiddleware.checksMethod(servedRoute.method)
            && servedRoute.middleware.includes(sessionIdentity)
            && servedRoute.middleware.includes(csrfCheckIdentity) === false);

        if (unprotectedRoutes.length === 0)
        {
            return;
        }

        log().channel("Session").warn(
            "These routes keep a session and can change something, and no CSRF token is checked on them, so a page on " +
            "another site could send them with a visitor's session. Add VerifyCsrfTokenMiddleware after SessionMiddleware, " +
            "as the web group has it, or take SessionMiddleware off a route that needs no session.",
            { routes: unprotectedRoutes.map((servedRoute) => `${servedRoute.method} ${servedRoute.path}`) }
        );
    }

    /**
     * Registers a listener that is told how each request's session was
     * saved, for another framework module: who the session belonged to
     * when the request began, who it belongs to now, and what the save
     * did. It is told once per request, after the session's own events,
     * and never for an aborted request, whose session is not saved.
     */
    public addFinaliseListener(listener: SessionFinaliseListener): void
    {
        this.finaliseListeners.push(listener);
    }

    public async finalise(context: Context, requestEnding: RequestEnding): Promise<void>
    {
        const startedSession = this.startedSessions.get(context);

        if (startedSession === undefined)
        {
            return;
        }

        // A second call for one request: the kernel reset the response
        // after the first, so what the session put on it is put back, and
        // nothing is saved again.
        if (startedSession.finalisation.stage !== "pending")
        {
            this.applyToResponse(context, startedSession);

            return;
        }

        // Closed before anything is saved, so nothing the save does, and
        // no failure of it, leaves a session that can still be written to.
        startedSession.state.close();

        const saved = await this.saveAndReleaseLock(context, startedSession, requestEnding);

        startedSession.state.clearTrackedChanges();
        this.applyToResponse(context, startedSession);

        for (const event of saved.events)
        {
            await this.frameworkEvents.dispatch(event);
        }

        if (requestEnding !== "aborted")
        {
            await this.tellFinaliseListeners(context, startedSession, saved);
        }
    }

    /**
     * Tells each finalise listener how the request's session was saved,
     * one after another. The save has already stood or been refused by
     * the time they run, so a listener that throws is logged here and
     * changes nothing: it must never read as a save that failed.
     */
    private async tellFinaliseListeners(context: Context, startedSession: StartedSession, saved: SessionSaveResult): Promise<void>
    {
        const loadedRecord = startedSession.identity.loadedRecord;

        for (const tellListener of this.finaliseListeners)
        {
            try
            {
                await tellListener({
                    context: context,
                    loadedSessionId: loadedRecord === null ? null : loadedRecord.id,
                    storedSessionId: saved.storedSessionId,
                    userIdAtStart: loadedRecord === null ? null : loadedRecord.userId,
                    userIdNow: startedSession.identity.userId,
                    save: saved.outcome,
                    endedSessionId: saved.endedSessionId,
                });
            }
            catch (listenerFailure)
            {
                log().channel("Session").error(
                    "A framework module's listener failed after a request's session was saved. The session was saved as the " +
                    "request left it, and the request goes on.",
                    {
                        method: context.request.method,
                        path: context.request.path,
                        error: ThrownValueDescriber.messageOf(listenerFailure),
                        stack: ThrownValueDescriber.stackOf(listenerFailure),
                    }
                );
            }
        }
    }

    /**
     * Takes the lock of the request's session, for `SessionLockMiddleware`:
     * waits until no other request holds it, then reads the session again,
     * so the request works on what the last holder saved. What the request
     * has already changed is kept on top of that.
     *
     * With sessions turned off, or no stored session to lock, it does
     * nothing. It asks again at growing intervals until
     * `session.lock.wait` has passed or the request is aborted, and then
     * refuses the request with a 503 and `Retry-After`. The lease lasts
     * `session.lock.lease` and is not renewed.
     *
     * Once the request's session has closed (its save is done, as it is
     * for a stream's producer) it throws `SessionClosedError` and takes no
     * lease, so a call that changes the session and takes the lock first,
     * such as a change of password, is refused before it writes anything.
     */
    public async lock(context: Context): Promise<void>
    {
        if (this.settings.isEnabled === false)
        {
            return;
        }

        const startedSession = this.startedSessions.get(context);

        if (startedSession === undefined)
        {
            throw new SessionNotStartedError("no-session-middleware");
        }

        if (startedSession.state.isClosed)
        {
            throw new SessionClosedError("lock()");
        }

        const loadedRecord = startedSession.identity.loadedRecord;

        if (loadedRecord === null || startedSession.lock.state === "held")
        {
            return;
        }

        await this.driverSource.requireOutsideTransaction("take a session's lock");

        const driver = await this.driverSource.driver();
        const lockOwner = Bun.randomUUIDv7();
        const waitStartedAtMs = performance.now();
        let pauseMs = SessionLifecycle.FIRST_LOCK_RETRY_PAUSE_MS;
        let request = await this.requestLock(driver, loadedRecord, lockOwner);

        while (request.lockOutcome.outcome === "unavailable")
        {
            const waitedMs = performance.now() - waitStartedAtMs;

            if (waitedMs >= this.settings.lockWaitMs || context.request.signal.aborted === true)
            {
                throw new ServiceUnavailableException(
                    SessionLifecycle.LOCK_RETRY_AFTER_SECONDS,
                    "Another request is using this session. Try again shortly."
                );
            }

            await Bun.sleep(Math.min(pauseMs, this.settings.lockWaitMs - waitedMs));

            pauseMs = Math.min(pauseMs * 2, SessionLifecycle.LONGEST_LOCK_RETRY_PAUSE_MS);
            request = await this.requestLock(driver, loadedRecord, lockOwner);
        }

        startedSession.recordLockHeld({
            state: "held",
            sessionId: loadedRecord.id,
            owner: lockOwner,
            leaseUntil: request.leaseUntil,
        });
        startedSession.identity.refreshLoadedRecord(request.lockOutcome.record);
        startedSession.state.reload(request.lockOutcome.record.values);
    }

    /**
     * Invalidates the request's session over what the request read with
     * it, for another framework module: the Auth module calls it for a
     * session that was made before its user was last signed out
     * everywhere.
     *
     * For the request it is `session.invalidate()`: the values are
     * removed now, and the session reads as having no id and no user.
     * The difference is at the save. The stored row is deleted only
     * while it still holds the ID this request loaded it by and no
     * other request holds its lock. Another request of the same session
     * that holds the lock, or has given the session a new ID, may have
     * changed what this request judged it by, so its row is left, the
     * browser's cookie is left, and nothing this request wrote to the
     * session afterwards is stored.
     *
     * With sessions turned off it does nothing. With sessions on, it
     * throws `SessionNotStartedError` on a request the session
     * middleware did not run on, and `SessionClosedError` once the
     * request's session has been saved.
     */
    public invalidateUnlessReplacedOrLocked(context: Context): void
    {
        if (this.settings.isEnabled === false)
        {
            return;
        }

        const startedSession = this.startedSessions.get(context);

        if (startedSession === undefined)
        {
            throw new SessionNotStartedError("no-session-middleware");
        }

        if (startedSession.state.isClosed)
        {
            throw new SessionClosedError("invalidateUnlessReplacedOrLocked()");
        }

        startedSession.state.noteUse();
        startedSession.state.clear();
        startedSession.identity.invalidateUnlessReplacedOrLocked();
    }

    /** One ask for the lock, with the instant the lease it asked for runs out. */
    private async requestLock(
        driver: SessionDriver,
        loadedRecord: SessionRecord,
        lockOwner: string
    ): Promise<{ readonly lockOutcome: SessionLockOutcome; readonly leaseUntil: Instant }>
    {
        const now = Clock.now();
        const leaseUntil = now.plus({ milliseconds: this.settings.lockLeaseMs });

        return {
            lockOutcome: await driver.acquireLock(loadedRecord.id, loadedRecord.tokenHash, lockOwner, now, leaseUntil),
            leaseUntil: leaseUntil,
        };
    }

    /**
     * Gives the request's session a new ID and a new CSRF token, and
     * keeps its user and its values, for another framework module: the
     * Auth module calls it when the session's user starts or stops
     * being signed in as another user. It is what a change of the
     * session's user does to the ID and the token, without the change
     * of user.
     *
     * With sessions turned off it does nothing. With sessions on, it
     * throws `SessionNotStartedError` on a request the session
     * middleware did not run on, and `SessionClosedError` once the
     * request's session has been saved.
     */
    public replaceIdAndCsrfToken(context: Context): void
    {
        if (this.settings.isEnabled === false)
        {
            return;
        }

        const startedSession = this.startedSessions.get(context);

        if (startedSession === undefined)
        {
            throw new SessionNotStartedError("no-session-middleware");
        }

        if (startedSession.state.isClosed)
        {
            throw new SessionClosedError("replaceIdAndCsrfToken()");
        }

        startedSession.state.noteUse();
        startedSession.identity.requestRotation();
        startedSession.state.write(SessionFrameworkKeys.CSRF_TOKEN, CsrfToken.generate());
    }

    /**
     * Deletes a user's sessions now, sparing the one named, for
     * `session.revokeOthers()`, and reports the revocation, which
     * dispatches its event when it deleted at least one.
     */
    private async revokeOtherSessions(userId: SessionUserId, sparedSessionId: string | null): Promise<number>
    {
        await this.driverSource.requireOutsideTransaction("revoke a user's other sessions");

        const revokedCount = await (await this.driverSource.driver()).deleteForUser(userId, sparedSessionId);

        await this.revocationReporter.report({ kind: "user", userId: userId, sparedSessionId: sparedSessionId }, revokedCount);

        return revokedCount;
    }

    /**
     * Makes the request's one save and records how it went, then releases
     * the lock the request holds, whether the save stood, wrote nothing or
     * failed. An aborted request saves nothing.
     */
    private async saveAndReleaseLock(
        context: Context,
        startedSession: StartedSession,
        requestEnding: RequestEnding
    ): Promise<SessionSaveResult>
    {
        try
        {
            if (requestEnding === "aborted")
            {
                startedSession.recordFinalised({ change: "unchanged" }, "not-saved");

                return SessionLifecycle.nothingToCarry("not-saved", "unchanged", null);
            }

            startedSession.state.ageFlashedValues();

            const saved = await this.saveChanges(context, startedSession, Clock.now());

            // Recorded as soon as the store has answered, before anything
            // else can throw: a later failure must not lead to a second save.
            startedSession.recordFinalised(saved.cookie, saved.storedState);

            return saved;
        }
        catch (saveFailure)
        {
            if (startedSession.finalisation.stage === "pending")
            {
                startedSession.recordSaveFailed();
            }

            throw saveFailure;
        }
        finally
        {
            await this.releaseHeldLock(context, startedSession);
        }
    }

    /**
     * What the request's cookie leads to. No query runs unless the request
     * sent exactly one cookie with the session's name, and it decrypted to
     * something shaped like an ID.
     */
    private async loadStoredSession(request: HttpRequest): Promise<SessionLoading>
    {
        const cookieName = this.settings.cookieName;
        const cookiesWithName = CookieHeaderParser.countNamed(request.header("Cookie"), cookieName);

        if (cookiesWithName === 0)
        {
            return SessionLifecycle.absent("no-cookie");
        }

        // Two cookies of one name is how another host on the same site
        // plants a session beside the application's own, and which of the
        // two is which cannot be told, so neither is used.
        if (cookiesWithName > 1)
        {
            log().channel("Session").debug(
                "A request sent more than one cookie with the session's name, so it was given no session. A browser sends " +
                "two when cookies of that name were set for different paths or domains, which changing session.cookie.path " +
                "or session.cookie.domain without also changing session.cookie.name causes.",
                { method: request.method, path: request.path, cookiesWithName: cookiesWithName }
            );

            return SessionLifecycle.absent("duplicate-cookie");
        }

        const presentedId = await request.cookie(cookieName);

        if (presentedId === undefined)
        {
            return SessionLifecycle.absent("unreadable-cookie");
        }

        const hashing = SessionToken.hashOf(presentedId);

        if (hashing.outcome === "malformed")
        {
            return SessionLifecycle.absent("malformed-id");
        }

        const finding = await (await this.driverSource.driver()).find(hashing.hash);

        if (finding.outcome === "none")
        {
            return SessionLifecycle.absent("unknown-id");
        }

        if (finding.outcome === "unreadable")
        {
            log().channel("Session").warn(
                "A stored session could not be read, so the request was given no session. The named field is outside its " +
                "domain: other code wrote the row, or it was edited by hand.",
                { method: request.method, path: request.path, field: finding.field }
            );

            return SessionLifecycle.absent("unreadable-row");
        }

        return this.judgeAgainstTimeouts(finding.record, Clock.now());
    }

    /**
     * A session is live while its absolute deadline is ahead and its last
     * activity is more recent than the idle timeout, the same two tests the
     * store lists and prunes sessions by.
     */
    private judgeAgainstTimeouts(record: SessionRecord, now: Instant): SessionLoading
    {
        const nowMs = now.toEpochMilliseconds();

        if (record.expiresAt.toEpochMilliseconds() <= nowMs)
        {
            return SessionLifecycle.absent("expired");
        }

        if (record.lastActivityAt.toEpochMilliseconds() <= nowMs - this.settings.idleTimeoutMs)
        {
            return SessionLifecycle.absent("idle");
        }

        return { outcome: "loaded", record: record };
    }

    /**
     * Makes the write this request's session needs, if it needs one, and
     * answers what the response must carry for it and which events report
     * it:
     *
     * - no stored session: one is created when the request left a value in
     *   it or attached a user;
     * - a stored session the request invalidated: its row is deleted, and
     *   what the request wrote afterwards is stored as a new session;
     * - a stored session invalidated over what the request read: the same,
     *   unless another request gave the session a new ID or holds its
     *   lock, in which case nothing is deleted or stored;
     * - any other stored session: its changes are saved, or its activity
     *   written, when either is due.
     */
    private async saveChanges(context: Context, startedSession: StartedSession, now: Instant): Promise<SessionSaveResult>
    {
        const loadedRecord = startedSession.identity.loadedRecord;

        if (loadedRecord === null)
        {
            return await this.createIfThereIsSomethingToStore(startedSession, now, [], { change: "unchanged" }, "unchanged", null);
        }

        const invalidation = startedSession.identity.invalidation;

        if (invalidation === "not-requested")
        {
            return await this.saveStoredSession(context, startedSession, loadedRecord, now);
        }

        const driver = await this.driverSource.driver();
        const heldLock = startedSession.lock;

        // A sign-out deletes by the row's id alone, never the ID the
        // request loaded it by: it must end the session even when
        // another request gave it a new ID meanwhile. A row another
        // request already deleted leaves nothing to report.
        const deletedCount = invalidation === "unconditional"
            ? await driver.deleteById(loadedRecord.id)
            : await driver.deleteUnlessReplacedOrLocked(
                loadedRecord.id,
                loadedRecord.tokenHash,
                heldLock.state === "held" ? heldLock.owner : null,
                now
            );

        if (invalidation === "unless-replaced-or-locked" && deletedCount === 0)
        {
            SessionLifecycle.reportLeftToAnotherRequest(context);

            return SessionLifecycle.nothingToCarry("superseded", "superseded", null);
        }

        const client = startedSession.client;

        return await this.createIfThereIsSomethingToStore(
            startedSession,
            now,
            deletedCount === 0
                ? []
                : [new SessionInvalidatedEvent(loadedRecord.id, loadedRecord.userId, client.ipAddress, client.userAgent)],
            { change: "expired", cookie: this.cookie.expiring(client.isSecureRequest) },
            "ended",
            loadedRecord.id
        );
    }

    /**
     * Stores a new session, under a new row id and a new ID, when the
     * request left a value in it or attached a user. Otherwise nothing is
     * stored, the response carries `cookieWhenNothingIsStored`, and the
     * save is reported as `outcomeWhenNothingIsStored`. `earlierEvents`
     * are the events of what was already written for this request,
     * dispatched before the new session's own, and `endedSessionId` is
     * the session the request loaded when it has just ended it.
     */
    private async createIfThereIsSomethingToStore(
        startedSession: StartedSession,
        now: Instant,
        earlierEvents: readonly FrameworkEvent[],
        cookieWhenNothingIsStored: SessionCookieChange,
        outcomeWhenNothingIsStored: "unchanged" | "ended",
        endedSessionId: string | null
    ): Promise<SessionSaveResult>
    {
        const { state, identity, client } = startedSession;
        const requestedUser = identity.requestedUser;
        const userId = requestedUser.change === "set" ? requestedUser.userId : null;

        if (state.holdsValues === false && userId === null)
        {
            return {
                cookie: cookieWhenNothingIsStored,
                storedState: "in-step",
                outcome: outcomeWhenNothingIsStored,
                storedSessionId: null,
                endedSessionId: endedSessionId,
                events: earlierEvents,
            };
        }

        const issuedId = SessionToken.issue();
        const sessionId = Bun.randomUUIDv7();
        const expiresAt = now.plus({ milliseconds: this.settings.absoluteTimeoutMs });

        await (await this.driverSource.driver()).create({
            id: sessionId,
            tokenHash: issuedId.hash,
            userId: userId,
            values: state.encodedValues(),
            ipAddress: client.ipAddress,
            userAgent: client.userAgent,
            createdAt: now,
            lastActivityAt: now,
            expiresAt: expiresAt,
        });

        const startedEvent = new SessionStartedEvent(sessionId, userId, client.ipAddress, client.userAgent);

        return {
            cookie: { change: "issued", cookie: this.cookie.carrying(issuedId.id, expiresAt, now, client.isSecureRequest) },
            storedState: "in-step",
            outcome: "saved",
            storedSessionId: sessionId,
            endedSessionId: endedSessionId,
            events: userId === null
                ? [...earlierEvents, startedEvent]
                : [
                    ...earlierEvents,
                    startedEvent,
                    new SessionUserAttachedEvent(sessionId, userId, null, client.ipAddress, client.userAgent),
                ],
        };
    }

    /**
     * Saves what the request changed on the stored session it loaded, in
     * one statement: its values, a new ID when one was asked for, a change
     * of user, and a new absolute deadline when a user was attached. With
     * nothing changed, it writes the session's activity when that is due.
     */
    private async saveStoredSession(
        context: Context,
        startedSession: StartedSession,
        loadedRecord: SessionRecord,
        now: Instant
    ): Promise<SessionSaveResult>
    {
        const { state, identity, client } = startedSession;
        const requestedUser = identity.requestedUser;

        if (state.hasChanges === false && identity.isRotationRequested === false && requestedUser.change === "unchanged")
        {
            const storedStateAfterActivityWrite = await this.writeActivityWhenDue(context, loadedRecord, client, now);

            return storedStateAfterActivityWrite === "superseded"
                ? SessionLifecycle.nothingToCarry("superseded", "superseded", null)
                : SessionLifecycle.nothingToCarry("in-step", "unchanged", loadedRecord.id);
        }

        // A user attached starts the absolute timeout again: the session
        // is as old as its sign-in.
        const isUserAttached = requestedUser.change === "set" && requestedUser.userId !== null;
        const expiresAt = isUserAttached ? now.plus({ milliseconds: this.settings.absoluteTimeoutMs }) : loadedRecord.expiresAt;
        const rotation: { readonly change: "unchanged" } | { readonly change: "rotated"; readonly id: string; readonly hash: string } =
            identity.isRotationRequested ? { change: "rotated", ...SessionToken.issue() } : { change: "unchanged" };

        const saveOutcome = await (await this.driverSource.driver()).save({
            sessionId: loadedRecord.id,
            loadedTokenHash: loadedRecord.tokenHash,
            removedKeys: state.removedKeyNames(),
            changedValues: state.changedValues(),
            token: rotation.change === "rotated" ? { change: "rotated", tokenHash: rotation.hash } : { change: "unchanged" },
            user: requestedUser,
            deadline: isUserAttached ? { change: "moved", expiresAt: expiresAt } : { change: "unchanged" },
            lastActivityAt: now,
            ipAddress: client.ipAddress,
            userAgent: client.userAgent,
        });

        if (saveOutcome.outcome === "superseded")
        {
            SessionLifecycle.reportSuperseded(context);

            return SessionLifecycle.nothingToCarry("superseded", "superseded", null);
        }

        return {
            cookie: rotation.change === "rotated"
                ? { change: "issued", cookie: this.cookie.carrying(rotation.id, expiresAt, now, client.isSecureRequest) }
                : { change: "unchanged" },
            storedState: "in-step",
            outcome: "saved",
            storedSessionId: loadedRecord.id,
            endedSessionId: null,
            events: SessionLifecycle.eventsOfSavedSession(startedSession, loadedRecord),
        };
    }

    /**
     * The event that reports what a save changed about a stored session's
     * identity: a user attached, a user detached, or a new ID alone. A
     * save that changed only values has none.
     */
    private static eventsOfSavedSession(startedSession: StartedSession, loadedRecord: SessionRecord): readonly FrameworkEvent[]
    {
        const { identity, client } = startedSession;
        const requestedUser = identity.requestedUser;

        if (requestedUser.change === "set" && requestedUser.userId !== null)
        {
            return [new SessionUserAttachedEvent(
                loadedRecord.id, requestedUser.userId, loadedRecord.userId, client.ipAddress, client.userAgent
            )];
        }

        if (requestedUser.change === "set" && loadedRecord.userId !== null)
        {
            return [new SessionUserDetachedEvent(loadedRecord.id, loadedRecord.userId, client.ipAddress, client.userAgent)];
        }

        if (identity.isRotationRequested)
        {
            // The user the session has now: unchanged, or none where a
            // user was attached and detached again in the one request.
            return [new SessionRegeneratedEvent(loadedRecord.id, identity.userId, client.ipAddress, client.userAgent)];
        }

        return [];
    }

    /**
     * Writes that the session was used, when its stored last activity is
     * older than `session.activityRenewalInterval`: the one write a request
     * that changed nothing makes. It answers how the stored session stands
     * afterwards: `superseded` when the write found the session's ID
     * rotated or the session revoked, and `in-step` otherwise, a write
     * that was not due included.
     */
    private async writeActivityWhenDue(
        context: Context,
        loadedRecord: SessionRecord,
        client: StartedSession["client"],
        now: Instant
    ): Promise<"in-step" | "superseded">
    {
        const sinceLastActivityMs = now.toEpochMilliseconds() - loadedRecord.lastActivityAt.toEpochMilliseconds();

        if (sinceLastActivityMs < this.settings.activityRenewalIntervalMs)
        {
            return "in-step";
        }

        const touchOutcome = await (await this.driverSource.driver()).touch(
            loadedRecord.id,
            loadedRecord.tokenHash,
            { at: now, ipAddress: client.ipAddress, userAgent: client.userAgent }
        );

        if (touchOutcome.outcome === "superseded")
        {
            SessionLifecycle.reportSuperseded(context);

            return "superseded";
        }

        return "in-step";
    }

    /**
     * Gives up the lock the request holds, when it holds one. It never
     * throws: a release that fails is logged, and the lease then runs out
     * by itself. A lease that had already run out, or that the row no
     * longer shows as this request's, means the request was not alone for
     * all of its run, which is logged as a warning.
     */
    private async releaseHeldLock(context: Context, startedSession: StartedSession): Promise<void>
    {
        const heldLock = startedSession.lock;

        if (heldLock.state === "not-held")
        {
            return;
        }

        startedSession.recordLockReleased();

        const outlivedLease = Clock.now().isAfter(heldLock.leaseUntil);

        try
        {
            const release = await (await this.driverSource.driver()).releaseLock(heldLock.sessionId, heldLock.owner);

            // An invalidated session's row is gone, so there is no lease
            // left on it to find.
            const lostLease = release.outcome === "not-held" && startedSession.identity.wasInvalidated === false;

            if (outlivedLease || lostLease)
            {
                log().channel("Session").warn(
                    "A request ran for longer than its session lock's lease, so another request on the same session " +
                    "may have run beside it. Raise session.lock.lease, or shorten what the route does while it holds the lock.",
                    { method: context.request.method, path: context.request.path }
                );
            }
        }
        catch (releaseFailure)
        {
            log().channel("Session").error(
                "A session's lock could not be released, so requests on that session wait until its lease runs out.",
                {
                    method: context.request.method,
                    path: context.request.path,
                    error: ThrownValueDescriber.messageOf(releaseFailure),
                    stack: ThrownValueDescriber.stackOf(releaseFailure),
                }
            );
        }
    }

    /**
     * Reports a session that was started but never finalised, when the
     * request's scope ends. The HTTP kernel finalises every response it
     * answers, so this fires only for a kernel built without the session
     * binding, where nothing the request changed in the session was saved.
     */
    private reportIfNeverFinalised(context: Context, startedSession: StartedSession): void
    {
        const requestFrame = RequestScope.currentFrame();

        if (requestFrame === null || requestFrame.requestScopedInstanceStore.isDisposed)
        {
            return;
        }

        requestFrame.requestScopedInstanceStore.onDispose(() =>
        {
            if (startedSession.finalisation.stage !== "pending")
            {
                return;
            }

            log().channel("Session").error(
                "A session was started for a request, but the request ended without the HTTP kernel finalising it, so " +
                "nothing the request changed in the session was saved and no session cookie was sent. An HTTP kernel " +
                "built by hand must be given the session binding its requests' contexts use.",
                { method: context.request.method, path: context.request.path }
            );
        });
    }

    /**
     * Puts on the response what the finalised session needs it to carry: a
     * newly issued ID's cookie, or the one that drops a deleted session's,
     * on a response no cache may store; `Vary: Cookie` when application
     * code used the session, since the response then depends on the
     * cookie; and the session's CSRF token.
     *
     * The kernel runs it a second time for one request after it has reset
     * the response, which puts each of these back. The token is then
     * written in another disguise, which checks as the first does.
     */
    private applyToResponse(context: Context, startedSession: StartedSession): void
    {
        const response = context.response;
        const finalisation = startedSession.finalisation;

        if (finalisation.stage === "finalised" && finalisation.cookie.change !== "unchanged")
        {
            response.cookie(finalisation.cookie.cookie);
            response.setHeader("Cache-Control", CacheHeaderGuard.PRIVATE_AND_NEVER_STORED);
        }

        if (startedSession.state.wasUsed)
        {
            response.vary("Cookie");
        }

        this.writeCsrfTokenHeader(context.request, response, startedSession);
    }

    /**
     * Writes the session's CSRF token on the response, in a new disguise,
     * so the page that made the request holds the current one. It is
     * written only when all of these hold:
     *
     * - the stored session holds a token: none is made here, so a visitor
     *   who only reads pages gets no session from it, and a token a save
     *   did not store is never sent;
     * - the request did not come from another site, so no other site's
     *   request is ever answered with a token.
     *
     * A response that carries it is the visitor's own: it is marked as one
     * no shared cache may store, and as varying on the cookie.
     */
    private writeCsrfTokenHeader(request: HttpRequest, response: HttpResponse, startedSession: StartedSession): void
    {
        const finalisation = startedSession.finalisation;

        if (finalisation.stage !== "finalised" || finalisation.storedState !== "in-step")
        {
            return;
        }

        const storedToken = startedSession.state.csrfToken();

        if (storedToken === null || this.originCheck.judge(request).origin === RequestOrigin.AnotherSite)
        {
            return;
        }

        response.setHeader(CsrfTokenNames.HEADER_NAME, CsrfTokenMask.disguise(storedToken));
        response.forbidSharedCaching();
        response.vary("Cookie");
    }

    /**
     * Records a write that found the session's ID rotated, or the session
     * revoked, while the request ran, and so wrote nothing. That is the
     * fence doing its work, and ordinary for a request that overlaps a
     * sign-in, so it is recorded at debug level.
     */
    private static reportSuperseded(context: Context): void
    {
        log().channel("Session").debug(
            "A request's session changes were not saved: the session's ID was rotated, or the session revoked, while the request ran.",
            { method: context.request.method, path: context.request.path }
        );
    }

    /**
     * Records a session that was to be ended over what the request read
     * with it, and was left as it is: another request gave it a new ID,
     * holds its lock, or had already deleted it. It is ordinary for a
     * request that overlaps a change of password made on the same
     * session, so it is recorded at debug level.
     */
    private static reportLeftToAnotherRequest(context: Context): void
    {
        log().channel("Session").debug(
            "A request's session was judged out of date and was not deleted: another request gave the session a new ID, " +
            "holds its lock, or had already deleted it while the request ran. Nothing of this request's session was stored, " +
            "and its cookie was left as it is.",
            { method: context.request.method, path: context.request.path }
        );
    }

    /** A save that leaves the browser's cookie as it is and has no event to dispatch. */
    private static nothingToCarry(
        storedState: SessionStoredState,
        outcome: SessionSaveOutcome,
        storedSessionId: string | null
    ): SessionSaveResult
    {
        return {
            cookie: { change: "unchanged" },
            storedState: storedState,
            outcome: outcome,
            storedSessionId: storedSessionId,
            endedSessionId: null,
            events: [],
        };
    }

    private static absent(reason: SessionAbsenceReason): SessionLoading
    {
        return { outcome: "none", reason: reason };
    }
}
