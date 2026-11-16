import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { Clock } from "@voltis/modules/DateTime/Clock";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { Context } from "@voltis/modules/Http/Context";
import { CookieHeaderParser } from "@voltis/modules/Http/Cookies/CookieHeaderParser";
import { CacheHeaderGuard } from "@voltis/modules/Http/Headers/CacheHeaderGuard";
import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RequestSessionBinding } from "@voltis/modules/Http/Session/Contracts/RequestSessionBinding";
import type { RequestEnding } from "@voltis/modules/Http/Session/Types/RequestEnding";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { SessionCookie } from "@voltis/modules/Session/Cookies/SessionCookie";
import { SessionNotStartedError } from "@voltis/modules/Session/Errors/SessionNotStartedError";
import { SessionClientReader } from "@voltis/modules/Session/Internal/SessionClientReader";
import type { SessionDriverSource } from "@voltis/modules/Session/Internal/SessionDriverSource";
import { SessionState } from "@voltis/modules/Session/Internal/SessionState";
import { SessionToken } from "@voltis/modules/Session/Internal/SessionToken";
import { StartedSession } from "@voltis/modules/Session/Internal/StartedSession";
import { RequestSession } from "@voltis/modules/Session/RequestSession";
import type { SessionSettings } from "@voltis/modules/Session/SessionSettings";
import type { SessionCookieChange } from "@voltis/modules/Session/Types/SessionFinalisation";
import type { SessionAbsenceReason, SessionLoading } from "@voltis/modules/Session/Types/SessionLoading";
import type { SessionRecord } from "@voltis/modules/Session/Types/SessionRecord";
import type { SessionWriteOutcome } from "@voltis/modules/Session/Types/SessionWriteOutcome";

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
 * - **One save per request.** A request's changes go in one statement,
 *   which applies only while the row still holds the ID the request
 *   loaded it by.
 * - **An aborted request saves nothing,** since whoever made it may never
 *   receive the cookie a save would need them to hold.
 * - **Once finalised, a request's session is closed,** and a second call
 *   for the same request saves nothing.
 *
 * Each request's session is kept here, keyed by its `Context`, so nothing
 * application code can reach holds the hash of the request's ID.
 */
export class SessionLifecycle implements RequestSessionBinding
{
    public static readonly displayName: string = "SessionLifecycle";

    private readonly startedSessions: WeakMap<Context, StartedSession> = new WeakMap();

    public constructor(
        private readonly settings: SessionSettings,
        private readonly driverSource: SessionDriverSource,
        private readonly cookie: SessionCookie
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
        const state = new SessionState(
            loading.outcome === "loaded" ? loading.record.values : null,
            () => context.response.forbidSharedCaching()
        );
        const startedSession = new StartedSession(
            loading,
            state,
            new RequestSession(state, this.settings.neverFlashedInputNames),
            SessionClientReader.read(context.request)
        );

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
            SessionLifecycle.applyToResponse(context.response, startedSession);

            return;
        }

        // Closed before anything is saved, so nothing the save does, and
        // no failure of it, leaves a session that can still be written to.
        startedSession.state.close();

        if (requestEnding === "aborted")
        {
            startedSession.recordFinalised({ change: "unchanged" });
            SessionLifecycle.applyToResponse(context.response, startedSession);

            return;
        }

        startedSession.state.ageFlashedValues();

        try
        {
            // Recorded as soon as the driver has answered, before anything
            // else can throw: a later failure must not lead to a second save.
            startedSession.recordFinalised(await this.saveChanges(context, startedSession, Clock.now()));
        }
        catch (saveFailure)
        {
            startedSession.recordSaveFailed();

            throw saveFailure;
        }

        startedSession.state.clearTrackedChanges();
        SessionLifecycle.applyToResponse(context.response, startedSession);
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
     * Makes the one write this request's session needs, if it needs one,
     * and answers what the response must carry for it:
     *
     * - no stored session, and values to store: a row is created under a
     *   new ID, which the cookie carries;
     * - a stored session the request changed: the changes are saved;
     * - a stored session left unchanged, whose last activity is older than
     *   `session.activityRenewalInterval`: its activity is written;
     * - anything else: nothing is written.
     */
    private async saveChanges(context: Context, startedSession: StartedSession, now: Instant): Promise<SessionCookieChange>
    {
        const { loading, state, client } = startedSession;

        if (loading.outcome === "none")
        {
            if (state.holdsValues === false)
            {
                return { change: "unchanged" };
            }

            const issuedId = SessionToken.issue();
            const expiresAt = now.plus({ milliseconds: this.settings.absoluteTimeoutMs });

            await (await this.driverSource.driver()).create({
                id: Bun.randomUUIDv7(),
                tokenHash: issuedId.hash,
                userId: null,
                values: state.encodedValues(),
                ipAddress: client.ipAddress,
                userAgent: client.userAgent,
                createdAt: now,
                lastActivityAt: now,
                expiresAt: expiresAt,
            });

            return { change: "issued", cookie: this.cookie.carrying(issuedId.id, expiresAt, now, client.isSecureRequest) };
        }

        const loadedRecord = loading.record;

        if (state.hasChanges)
        {
            const saveOutcome = await (await this.driverSource.driver()).save({
                sessionId: loadedRecord.id,
                loadedTokenHash: loadedRecord.tokenHash,
                removedKeys: state.removedKeyNames(),
                changedValues: state.changedValues(),
                token: { change: "unchanged" },
                user: { change: "unchanged" },
                deadline: { change: "unchanged" },
                lastActivityAt: now,
                ipAddress: client.ipAddress,
                userAgent: client.userAgent,
            });

            SessionLifecycle.reportIfSuperseded(context, saveOutcome);

            return { change: "unchanged" };
        }

        if (this.isActivityRenewalDue(loadedRecord, now))
        {
            const touchOutcome = await (await this.driverSource.driver()).touch(
                loadedRecord.id,
                loadedRecord.tokenHash,
                { at: now, ipAddress: client.ipAddress, userAgent: client.userAgent }
            );

            SessionLifecycle.reportIfSuperseded(context, touchOutcome);
        }

        return { change: "unchanged" };
    }

    private isActivityRenewalDue(loadedRecord: SessionRecord, now: Instant): boolean
    {
        const sinceLastActivityMs = now.toEpochMilliseconds() - loadedRecord.lastActivityAt.toEpochMilliseconds();

        return sinceLastActivityMs >= this.settings.activityRenewalIntervalMs;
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
     * newly issued ID's cookie, on a response no cache may store, and
     * `Vary: Cookie` when application code used the session, since the
     * response then depends on the cookie.
     */
    private static applyToResponse(response: HttpResponse, startedSession: StartedSession): void
    {
        const finalisation = startedSession.finalisation;

        if (finalisation.stage === "finalised" && finalisation.cookie.change === "issued")
        {
            response.cookie(finalisation.cookie.cookie);
            response.setHeader("Cache-Control", CacheHeaderGuard.PRIVATE_AND_NEVER_STORED);
        }

        if (startedSession.state.wasUsed)
        {
            response.vary("Cookie");
        }
    }

    /**
     * A write that found the session's ID rotated, or the session revoked,
     * while the request ran wrote nothing. That is the fence doing its
     * work, and ordinary for a request that overlaps a sign-in, so it is
     * recorded at debug level.
     */
    private static reportIfSuperseded(context: Context, writeOutcome: SessionWriteOutcome): void
    {
        if (writeOutcome.outcome === "applied")
        {
            return;
        }

        log().channel("Session").debug(
            "A request's session changes were not saved: the session's ID was rotated, or the session revoked, while the request ran.",
            { method: context.request.method, path: context.request.path }
        );
    }

    private static absent(reason: SessionAbsenceReason): SessionLoading
    {
        return { outcome: "none", reason: reason };
    }
}
