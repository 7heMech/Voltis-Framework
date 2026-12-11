import { describe, expect, test } from "bun:test";

import { Auth } from "#voltis/modules/Auth/Auth";
import { AuthSettings } from "#voltis/modules/Auth/AuthSettings";
import { VerificationCodePurpose } from "#voltis/modules/Auth/Enums/VerificationCodePurpose";
import { AuthenticatedStreamRegistry } from "#voltis/modules/Auth/Internal/AuthenticatedStreamRegistry";
import { AllowWhileImpersonatingMiddleware } from "#voltis/modules/Auth/Middleware/AllowWhileImpersonatingMiddleware";
import type { AuthUser } from "#voltis/modules/Auth/Types/AuthUser";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { Clock } from "#voltis/modules/DateTime/Clock";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { RouteContext } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import type { EventStreamWriter } from "#voltis/modules/Http/Streaming/EventStreamWriter";
import { getGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { RequestIdProcessor } from "#voltis/modules/Logging/Processors/RequestIdProcessor";
import { UserIdProcessor } from "#voltis/modules/Logging/Processors/UserIdProcessor";
import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import { SessionClosedError } from "#voltis/modules/Session/Errors/SessionClosedError";
import { SessionFrameworkKeys } from "#voltis/modules/Session/Internal/SessionFrameworkKeys";
import type { SessionRecord } from "#voltis/modules/Session/Types/SessionRecord";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AbortSignalWaiter } from "#voltis/modules/Testing/Internal/Async/AbortSignalWaiter";
import { AuthModuleBoot } from "#voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthStatementAnswers } from "#voltis/modules/Testing/Internal/Auth/AuthStatementAnswers";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { SignedInClient } from "#voltis/modules/Testing/Internal/Auth/SignedInClient";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { TestVerificationCodes } from "#voltis/modules/Testing/Internal/Auth/TestVerificationCodes";
import type { FakeOrmAnswer, FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { recordsCapturedOnChannel } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { OpenedEventStream } from "#voltis/modules/Testing/Internal/Session/OpenedEventStream";
import { TimerRecorder } from "#voltis/modules/Testing/Internal/Timers/TimerRecorder";
import type { PlainDataValue } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";

/**
 * The open streams of signed-in requests, and what ends each one: the
 * registry the Auth module keeps, driven through the real kernel, the
 * session over its in-memory store, the loader and the fake database.
 *
 * It is needed because a stream is one request that stays open and
 * makes no further request for the loader to judge, so a signed-out,
 * revoked, deleted or no-longer-allowed user could otherwise go on
 * receiving it. These cases pin that a signed-in request's stream is
 * registered as its session is saved, and ended at once instead when
 * that save did not leave the session its user's, that a call made
 * inside a producer cannot change the session, that each change that
 * ends a session in this process ends its streams at once, as a clean
 * close, that the recheck (driven through the registry's public
 * `recheck()`) holds every stream to what a request would be held to,
 * the stamp, the rule and an impersonation's time limit among it, and
 * that the timer behind the recheck is armed once, lets the process
 * exit, stops with the last stream and ends every stream after three
 * failed turns.
 */

const PASSWORD = "correct horse battery staple";

const ADMIN = { id: 1, email: "admin@example.test" } as const;

const ADA = { id: 2, email: "ada@example.test" } as const;

const BOB = { id: 3, email: "bob@example.test" } as const;

/** A sessions-invalidated stamp other than the one every held user starts with, as a change of password or of email address writes. */
const NEW_STAMP = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

/** The read of one user's whole row by id, which the loader, every finder and the recheck's rule check send. */
const USER_ROW_BY_ID = '"users"."updated_at" as "c7" from "users" where "users"."id" = $1';

/** The recheck's one read of the stamps of the users with open streams, with the id as `c0` and the stamp as `c1`. */
const USERS_STAMPS_READ = '"users"."id" as "c0", "users"."sessions_invalidated_stamp" as "c1" from "users" where "users"."id" = any(';

/** The address Ada asks to change her email address to. */
const ADAS_NEW_EMAIL = "ada.new@example.test";

/** The code mailed for the change Ada asked for, as its eight characters. */
const EMAIL_CHANGE_CODE = "K7QM4XTP";

/** The token hash another request of the same session leaves on the stored row when it gives the session a new ID. */
const ANOTHER_REQUESTS_TOKEN_HASH = "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0";

/** `auth.impersonation.maxDuration` as the wiring's settings have it, an hour. */
const DEFAULT_TIME_LIMIT_MS = 60 * 60 * 1000;

/** What a call made inside a stream's producer did: returned, or threw, and what. */
type ProducerCallOutcome = "returned" | "threw SessionClosedError" | `threw ${string}` | "not made";

/** What a stream's producer sends first: who its request acts as, and what reading the session and signing out did there. */
type StreamGreeting = {
    readonly userId: string | null;
    readonly impersonatorId: string | null;
    readonly sessionRead: ProducerCallOutcome;
    readonly signOut: ProducerCallOutcome;
};

/** A call a case has a stream's producer make, with its request's context. */
type ProducerCall = (context: RouteContext) => Promise<unknown>;

/** What the producer of a stream opened with `openStreamMakingCall()` sends first: what its call did. */
type ProducerCallReport = {
    readonly outcome: ProducerCallOutcome;
};

/**
 * A call that changes the session, made inside a stream's producer: who
 * opens the stream, whose stored session it is, what the case does
 * before opening it, and the call itself.
 */
type SessionChangingCall = {
    readonly signedInAs: string;
    readonly sessionUserId: number;
    readonly prepare: (scenario: StreamScenario, client: SignedInClient) => Promise<void>;
    readonly call: ProducerCall;
};

/** Opens the stream at `path` with `client`'s session, as a browser's `EventSource` does. */
async function openStream(client: SignedInClient, path: string = "/stream"): Promise<OpenedEventStream>
{
    return OpenedEventStream.over(await client.send("GET", path));
}

/** Who the app's rule lets sign in as another user, which a case changes as it runs. */
type ImpersonationRuleAnswer = {
    allows: (impersonatorId: unknown) => boolean;
};

/**
 * The Auth module with three users, a sign-in route, and the routes these
 * cases open streams on and end them with: a stream behind the auth
 * group, ones whose request first revokes its own session, signs itself
 * out, takes its user off its session or finds its session given a new
 * ID meanwhile, one whose producer makes a call a case hands it, one a
 * guest can open, and routes that sign out, change the password, confirm
 * a change of email address, and start and stop signing in as another
 * user.
 */
class StreamScenario
{
    /** The call the next stream opened with `openStreamMakingCall()` has its producer make. */
    private producerCall: ProducerCall | null = null;

    private constructor(
        public readonly wiring: AuthTestWiring,
        public readonly impersonationRule: ImpersonationRuleAnswer,
        public readonly registry: AuthenticatedStreamRegistry
    ) {}

    /** The scenario, with the app's rule for signing in as another user given to `Auth.configure()` unless `withRule` is false. */
    public static async create(
        options: AuthTestWiringOptions & {
            readonly userIds?: { readonly admin: number | string; readonly ada: number | string; readonly bob: number | string };
            readonly withRule?: boolean;
        } = {}
    ): Promise<StreamScenario>
    {
        const impersonationRule: ImpersonationRuleAnswer = { allows: (impersonatorId) => impersonatorId === ADMIN.id };
        const { userIds, withRule, ...wiringOptions } = options;
        const wiring = await AuthTestWiring.create({
            ...wiringOptions,
            ...(withRule === false
                ? {}
                : { allowImpersonationWhen: (signedInUser: AuthUser) => impersonationRule.allows(TestUsersTable.rowOf(signedInUser).id) }),
        });
        const passwordHash = await wiring.hashes.make(PASSWORD);
        const ids = userIds ?? { admin: ADMIN.id, ada: ADA.id, bob: BOB.id };

        wiring.database.hold(TestUsersTable.TABLE_NAME, [
            TestUsersTable.heldRow({ id: ids.admin, email: ADMIN.email, firstName: "Admin", passwordHash: passwordHash }),
            TestUsersTable.heldRow({ id: ids.ada, email: ADA.email, firstName: "Ada", passwordHash: passwordHash }),
            TestUsersTable.heldRow({ id: ids.bob, email: BOB.email, firstName: "Bob", passwordHash: passwordHash }),
        ]);

        // The container only uses this class as a lookup token, as the
        // module's own registration does.
        const registry = await wiring.container.resolve(AuthenticatedStreamRegistry as unknown as ServiceConstructor<AuthenticatedStreamRegistry>);
        const scenario = new StreamScenario(wiring, impersonationRule, registry);

        scenario.registerRoutes();

        return scenario;
    }

    /** A client signed in as the user with `emailAddress`, on a session of its own. */
    public async signedIn(emailAddress: string): Promise<SignedInClient>
    {
        return await this.wiring.signedInClient(emailAddress, PASSWORD);
    }

    /**
     * Has the fake hold Ada's change of address to `ADAS_NEW_EMAIL`,
     * asked for now and waiting with `EMAIL_CHANGE_CODE`, as the row
     * `requestEmailChange()` leaves once its code is mailed.
     */
    public async holdAdasWaitingEmailChange(): Promise<void>
    {
        this.wiring.database.hold(TestVerificationCodes.TABLE_NAME, [TestVerificationCodes.heldRow({
            id: "5c1e9f2a-7b3d-4e6f-9a0b-1c2d3e4f5a6b",
            userId: ADA.id,
            purpose: VerificationCodePurpose.ProveNewAddress,
            email: ADAS_NEW_EMAIL,
            codeHash: await this.wiring.hashes.make(EMAIL_CHANGE_CODE),
        })]);
    }

    /** Holds Ada's waiting change of address, and answers the write that confirming it sends as Postgres would. */
    public async holdAdasEmailChangeReadyToConfirm(): Promise<void>
    {
        await this.holdAdasWaitingEmailChange();
        AuthStatementAnswers.addressWritten(this.wiring.database, NEW_STAMP);
    }

    /** Signs `client`'s user in as the user with `targetId`, for `maxDurationMs` when one is given. */
    public async impersonate(client: SignedInClient, targetId: number | string, maxDurationMs?: number): Promise<void>
    {
        const started = await client.send("POST", "/impersonate", { json: { targetId: targetId, maxDurationMs: maxDurationMs ?? null } });

        if (started.response.status !== 204)
        {
            throw new Error(`Signing in as user ${String(targetId)} was answered with ${started.response.status}.`);
        }
    }

    /** The stored sessions of `userId`, oldest first. */
    public storedSessionsOf(userId: number | string): readonly SessionRecord[]
    {
        return this.wiring.sessionStore.storedRecords().filter((record) => String(record.userId) === String(userId));
    }

    /** The one stored session of `userId`. Fails when there is not exactly one. */
    public storedSessionOf(userId: number | string): SessionRecord
    {
        const records = this.storedSessionsOf(userId);
        const [onlyRecord] = records;

        if (onlyRecord === undefined || records.length !== 1)
        {
            throw new Error(`Expected one stored session of user ${String(userId)}, and the store holds ${records.length}.`);
        }

        return onlyRecord;
    }

    /** Stores `record` with `values` over its own, as another server process saving the session would. */
    public storeSessionValues(record: SessionRecord, values: Readonly<Record<string, PlainDataValue | undefined>>): void
    {
        const storedValues: Record<string, PlainDataValue> = {};

        for (const [storedKey, storedValue] of Object.entries({ ...record.values, ...values }))
        {
            if (storedValue !== undefined)
            {
                storedValues[storedKey] = storedValue;
            }
        }

        this.wiring.sessionStore.seed({ ...record, values: storedValues });
    }

    /** The session manager, as code outside a request reaches it in this process. */
    public sessionManager(): NonNullable<AuthTestWiring["sessions"]>["manager"]
    {
        const sessions = this.wiring.sessions;

        if (sessions === null)
        {
            throw new Error("The scenario was built with no Session module.");
        }

        return sessions.manager;
    }

    /**
     * Opens a stream with `client`'s session whose producer makes `call`
     * once it starts, sends what the call did as its first event, and
     * then stays open until its stream ends.
     */
    public async openStreamMakingCall(client: SignedInClient, call: ProducerCall): Promise<OpenedEventStream>
    {
        this.producerCall = call;

        try
        {
            return await openStream(client, "/stream-making-call");
        }
        finally
        {
            this.producerCall = null;
        }
    }

    private registerRoutes(): void
    {
        this.wiring.signInRoute();
        this.wiring.webRoute("POST", "/sign-out", StreamScenario.signOut).middleware(AllowWhileImpersonatingMiddleware);
        this.wiring.webRoute("POST", "/impersonate", StreamScenario.impersonateTarget).middleware(AllowWhileImpersonatingMiddleware);
        this.wiring.webRoute("POST", "/stop", StreamScenario.stopImpersonating).middleware(AllowWhileImpersonatingMiddleware);
        this.wiring.webRoute("POST", "/change-password", StreamScenario.changePassword);
        this.wiring.webRoute("POST", "/confirm-email-change", StreamScenario.confirmEmailChange);
        this.wiring.webRoute("GET", "/who", (context) => context.response.json({ isImpersonating: context.auth.isImpersonating }));
        this.wiring.authRoute("GET", "/stream", (context) => StreamScenario.greetingStream(context, { triesToSignOut: false }));
        this.wiring.authRoute("GET", "/stream-signing-out", (context) => StreamScenario.greetingStream(context, { triesToSignOut: true }));
        this.wiring.authRoute("GET", "/stream-after-revoking-its-session", async (context) => await this.streamAfterRevokingItsSession(context));
        this.wiring.authRoute("GET", "/stream-after-signing-itself-out", StreamScenario.streamAfterSigningItselfOut);
        this.wiring.authRoute("GET", "/stream-after-detaching-its-user", StreamScenario.streamAfterDetachingItsUser);
        this.wiring.authRoute("GET", "/stream-after-its-session-id-changed", (context) => this.streamAfterItsSessionIdChanged(context));
        this.wiring.authRoute("GET", "/stream-making-call", (context) => this.streamMakingCall(context));
        this.wiring.authRoute("GET", "/plain", (context) => context.response.json({ streamed: false }));
        this.wiring.webRoute("GET", "/guest-stream", (context) => StreamScenario.greetingStream(context, { triesToSignOut: false }));
    }

    /** Revokes the request's own session, as another request could while this one ran, then answers with a stream. */
    private async streamAfterRevokingItsSession(context: RouteContext): Promise<HttpResponse>
    {
        await this.sessionManager().revoke(String(context.session.id));

        return StreamScenario.greetingStream(context, { triesToSignOut: false });
    }

    /**
     * Gives the stored session a new ID, as another request of the same
     * session could while this one ran, then asks for a new ID itself, so
     * this request's save finds the session changed under it and stores
     * nothing. Then answers with a stream.
     */
    private streamAfterItsSessionIdChanged(context: RouteContext): HttpResponse
    {
        const storedRecord = this.wiring.sessionStore.storedRecord(String(context.session.id));

        if (storedRecord === null)
        {
            throw new Error("The request's own session is not stored.");
        }

        this.wiring.sessionStore.seed({ ...storedRecord, tokenHash: ANOTHER_REQUESTS_TOKEN_HASH });
        context.session.regenerate();

        return StreamScenario.greetingStream(context, { triesToSignOut: false });
    }

    /** A stream whose producer makes the call a case handed `openStreamMakingCall()`, sends what it did, and stays open. */
    private streamMakingCall(context: RouteContext): HttpResponse
    {
        const call = this.producerCall;

        if (call === null)
        {
            throw new Error("A stream was opened on the route that makes a case's call, with no call handed to it.");
        }

        return context.response.eventStream(async (stream: EventStreamWriter) =>
        {
            const report: ProducerCallReport = { outcome: await StreamScenario.outcomeOf(async () => await call(context)) };

            await stream.send(report, { event: "call" });
            await AbortSignalWaiter.untilAborted(stream.signal);
        }, { heartbeatIntervalMs: 0 });
    }

    /** Signs its own session out, then answers with a stream. */
    private static async streamAfterSigningItselfOut(context: RouteContext): Promise<HttpResponse>
    {
        await context.auth.invalidateSession();

        return StreamScenario.greetingStream(context, { triesToSignOut: false });
    }

    /** Takes the user off its own session, keeping the session's values, then answers with a stream. */
    private static streamAfterDetachingItsUser(context: RouteContext): HttpResponse
    {
        context.session.detachUser();

        return StreamScenario.greetingStream(context, { triesToSignOut: false });
    }

    /**
     * A stream whose producer logs a record, then sends who its request
     * acts as and what reading the session did there, and, when asked,
     * what signing out did there, and then stays open until its stream
     * ends.
     */
    private static greetingStream(context: RouteContext, options: { readonly triesToSignOut: boolean }): HttpResponse
    {
        return context.response.eventStream(async (stream: EventStreamWriter) =>
        {
            log().channel("app").info("A stream's producer started.");

            const impersonator = context.auth.impersonator;
            const greeting: StreamGreeting = {
                userId: context.user === null ? null : String(TestUsersTable.rowOf(context.user).id),
                impersonatorId: impersonator === null ? null : String(TestUsersTable.rowOf(impersonator).id),
                sessionRead: await StreamScenario.outcomeOf(async () => context.session.id),
                signOut: options.triesToSignOut ? await StreamScenario.outcomeOf(async () => await context.auth.invalidateSession()) : "not made",
            };

            await stream.send(greeting, { event: "who" });
            await AbortSignalWaiter.untilAborted(stream.signal);
        }, { heartbeatIntervalMs: 0 });
    }

    /** What `work` did, run inside a producer: a refusal of the session's own is told apart by its class. */
    private static async outcomeOf(work: () => Promise<unknown>): Promise<ProducerCallOutcome>
    {
        try
        {
            await work();

            return "returned";
        }
        catch (thrown)
        {
            return thrown instanceof SessionClosedError ? "threw SessionClosedError" : `threw ${String(thrown)}`;
        }
    }

    private static async signOut(context: RouteContext): Promise<HttpResponse>
    {
        await context.auth.invalidateSession();

        return context.response.noContent();
    }

    private static async impersonateTarget(context: RouteContext): Promise<HttpResponse>
    {
        const input = await context.request.json<{ targetId: number | string; maxDurationMs: number | null }>();
        const target = await Auth.findUserOrFail(input.targetId);

        await context.auth.impersonate(target, input.maxDurationMs === null ? {} : { maxDuration: Duration.ofMilliseconds(input.maxDurationMs) });

        return context.response.noContent();
    }

    private static async stopImpersonating(context: RouteContext): Promise<HttpResponse>
    {
        await context.auth.stopImpersonating();

        return context.response.noContent();
    }

    private static async changePassword(context: RouteContext): Promise<HttpResponse>
    {
        await context.auth.changePassword({ currentPassword: PASSWORD, password: "a brand new passphrase" });

        return context.response.noContent();
    }

    private static async confirmEmailChange(context: RouteContext): Promise<HttpResponse>
    {
        await context.auth.confirmEmailChange((await context.request.json<{ code: string }>()).code);

        return context.response.noContent();
    }
}

/** Answers the recheck's next read of stamps with `stamp` as the user with `userId`'s. */
function answerStampsReadWithStamp(database: FakeOrmDatabase, userId: number | string, stamp: string): void
{
    database.reshapeAnswerToNextStatementContaining(USERS_STAMPS_READ, (answer) => ({
        ...answer,
        rows: answer.rows.map((row) => String(row["c0"]) === String(userId) ? { ...row, c1: stamp } : row),
    }));
}

/** Answers the recheck's next read of stamps with no row for the user with `userId`, as once that user is deleted. */
function answerStampsReadWithoutUser(database: FakeOrmDatabase, userId: number | string): void
{
    database.reshapeAnswerToNextStatementContaining(USERS_STAMPS_READ, (answer) => ({
        ...answer,
        rows: answer.rows.filter((row) => String(row["c0"]) !== String(userId)),
    }));
}

/** The text of each statement that writes, of those sent after the first `sentBefore`. */
function writesSentSince(database: FakeOrmDatabase, sentBefore: number): readonly string[]
{
    return database.statements().slice(sentBefore)
        .map((statement) => statement.text)
        .filter((text) => /^(insert|update|delete)\b/i.test(text.trimStart()));
}

/** Answers the deletion of the user with `userId` as Postgres would, with the deleted row's id: the fake deletes nothing. */
function answerDeletionOf(database: FakeOrmDatabase, userId: number | string): void
{
    database.reshapeAnswerToNextStatementContaining('delete from "users"', () => ({
        rows: [{ c0: userId }],
        affectedCount: 1,
        columnNames: ["c0"],
    }));
}

/**
 * Runs `work` with a timer recorder installed, which arms a timer that
 * asks for a delay `shortenedDelays` names with the shorter delay beside
 * it, and restores the global timers afterwards whatever happens.
 */
async function withRecordedTimers(
    shortenedDelays: readonly (readonly [number, number])[],
    work: (recorder: TimerRecorder) => Promise<void>
): Promise<void>
{
    const recorder = TimerRecorder.install({ shortenedDelays: new Map(shortenedDelays) });

    try
    {
        await work(recorder);
    }
    finally
    {
        recorder.restore();
    }
}

OpenedEventStream.installTeardown();
AuthTestWiring.installIsolation();

describe("registering a stream", () =>
{
    test("a signed-in request's stream is registered as its request's session is saved, before its body is read", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);

        const stream = await openStream(ada);

        expect(scenario.registry.openStreamCount).toBe(1);
        expect(stream.isEnded).toBe(false);
    });

    test("a guest's stream is never registered, and nothing here ends it", async () =>
    {
        const scenario = await StreamScenario.create();

        const stream = await openStream(scenario.wiring.client(), "/guest-stream");

        expect((await stream.firstEventData<StreamGreeting>()).userId).toBeNull();
        expect(scenario.registry.openStreamCount).toBe(0);
        expect(stream.isEnded).toBe(false);
    });

    test("a signed-in request whose answer is not streamed registers nothing", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);

        const answered = await ada.send("GET", "/plain");

        expect(answered.response.status).toBe(200);
        expect(scenario.registry.openStreamCount).toBe(0);
    });

    test("a stream whose session was revoked while its request ran is ended at once, closes with no event, and is never registered", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);

        const stream = await openStream(ada, "/stream-after-revoking-its-session");

        expect(stream.isEnded).toBe(true);
        expect(scenario.registry.openStreamCount).toBe(0);
        expect(await stream.ending()).toEqual({ text: "", closedCleanly: true });
    });

    test("a stream whose request signed its own session out is ended at once, closes with no event, and is never registered", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);

        const stream = await openStream(ada, "/stream-after-signing-itself-out");

        expect(scenario.storedSessionsOf(ADA.id)).toHaveLength(0);
        expect(stream.isEnded).toBe(true);
        expect(scenario.registry.openStreamCount).toBe(0);
        expect(await stream.ending()).toEqual({ text: "", closedCleanly: true });
    });

    test("a stream whose request's save was superseded, another request having given the session a new ID meanwhile, is ended at once, closes with no event, and is never registered", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);

        const stream = await openStream(ada, "/stream-after-its-session-id-changed");

        expect(scenario.storedSessionOf(ADA.id).tokenHash).toBe(ANOTHER_REQUESTS_TOKEN_HASH);
        expect(stream.isEnded).toBe(true);
        expect(scenario.registry.openStreamCount).toBe(0);
        expect(await stream.ending()).toEqual({ text: "", closedCleanly: true });
    });

    test("a stream whose request left its session with no user is ended at once from what the save reported, without asking the store, and is never registered", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const storeReadsBefore = scenario.wiring.sessionStore.callsOf("findLiveOwnersByIds");

        const stream = await openStream(ada, "/stream-after-detaching-its-user");

        // The save stored the session on its own row, with no user: the
        // stream is ended from that report alone, so the store is not
        // asked whether the session is still Ada's.
        expect(scenario.storedSessionsOf(ADA.id)).toHaveLength(0);
        expect(scenario.wiring.sessionStore.callsOf("findLiveOwnersByIds")).toBe(storeReadsBefore);
        expect(stream.isEnded).toBe(true);
        expect(scenario.registry.openStreamCount).toBe(0);
        expect(await stream.ending()).toEqual({ text: "", closedCleanly: true });
    });

    test("a stream whose session cannot be read as it is registered is ended at once, and that is logged on the Auth channel", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);

        scenario.wiring.sessionStore.failNext("findLiveOwnersByIds", new Error("the session store is unreachable"));

        const stream = await openStream(ada);
        const failures = (await recordsCapturedOnChannel(scenario.wiring.log, "Auth"))
            .filter((record) => record.message.includes("was ended as it began, because its session could not be read"));

        expect(stream.isEnded).toBe(true);
        expect(scenario.registry.openStreamCount).toBe(0);
        expect(failures).toHaveLength(1);
        expect(failures[0]?.level).toBe(LogLevel.ERROR);
        expect(failures[0]?.context).toMatchObject({ userId: ADA.id, error: "the session store is unreachable" });
    });
});

describe("the stream's producer", () =>
{
    test("context.user is readable inside the producer, where the session is closed", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);

        const greeting = await (await openStream(ada)).firstEventData<StreamGreeting>();

        expect(greeting.userId).toBe(String(ADA.id));
        expect(greeting.impersonatorId).toBeNull();
        expect(greeting.sessionRead).toBe("threw SessionClosedError");
    });

    test("a context.auth call that changes the session, made inside the producer, is refused with the session's own SessionClosedError, and the session goes on", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);

        const stream = await openStream(ada, "/stream-signing-out");

        expect((await stream.firstEventData<StreamGreeting>()).signOut).toBe("threw SessionClosedError");
        expect(scenario.storedSessionsOf(ADA.id)).toHaveLength(1);
        expect(scenario.registry.openStreamCount).toBe(1);
        expect(stream.isEnded).toBe(false);
    });

    test("a record the producer logs carries the id of its request's user", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);

        getGlobalLogger().addProcessor(new UserIdProcessor());
        await (await openStream(ada)).firstEventData<StreamGreeting>();

        const producerRecords = (await recordsCapturedOnChannel(scenario.wiring.log, "app"))
            .filter((record) => record.message === "A stream's producer started.");

        expect(producerRecords).toHaveLength(1);
        expect(producerRecords[0]?.extra["userId"]).toBe(ADA.id);
        expect(producerRecords[0]?.extra["impersonatorId"]).toBeUndefined();
    });

    test("with each request given an id, a record the producer logs after its handler has returned carries its own request's id, beside its user's id", async () =>
    {
        const scenario = await StreamScenario.create({ givesRequestIds: true });
        const ada = await scenario.signedIn(ADA.email);

        getGlobalLogger().addProcessor(new RequestIdProcessor()).addProcessor(new UserIdProcessor());

        const stream = await openStream(ada);

        // Another request runs and ends before the producer starts, so an
        // id left over from the last request to run would be that one's.
        await ada.send("GET", "/who");
        await stream.firstEventData<StreamGreeting>();

        const producerRecords = (await recordsCapturedOnChannel(scenario.wiring.log, "app"))
            .filter((record) => record.message === "A stream's producer started.");

        expect(stream.sent.context.requestId).not.toBeNull();
        expect(producerRecords).toHaveLength(1);
        expect(producerRecords[0]?.extra).toMatchObject({ requestId: stream.sent.context.requestId, userId: ADA.id });
    });

    test("a stream opened while signed in as another user: its producer reads the other user, and the impersonator behind them", async () =>
    {
        const scenario = await StreamScenario.create();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.impersonate(admin, ADA.id);

        const greeting = await (await openStream(admin)).firstEventData<StreamGreeting>();

        expect(greeting.userId).toBe(String(ADA.id));
        expect(greeting.impersonatorId).toBe(String(ADMIN.id));
    });

    test("a stream opened while signed in as another user: its producer's records carry both ids", async () =>
    {
        const scenario = await StreamScenario.create();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.impersonate(admin, ADA.id);
        getGlobalLogger().addProcessor(new UserIdProcessor());
        await (await openStream(admin)).firstEventData<StreamGreeting>();

        const producerRecords = (await recordsCapturedOnChannel(scenario.wiring.log, "app"))
            .filter((record) => record.message === "A stream's producer started.");

        expect(producerRecords[0]?.extra).toMatchObject({ userId: ADA.id, impersonatorId: ADMIN.id });
    });

    test("with no rule given to Auth.configure(), a stream opened on a session that records an impersonation acts as the impersonator, never the other user", async () =>
    {
        const scenario = await StreamScenario.create({ withRule: false });
        const admin = await scenario.signedIn(ADMIN.email);

        // A record of an impersonation, as the session holds it from a
        // time when the app still gave a rule.
        scenario.storeSessionValues(scenario.storedSessionOf(ADMIN.id), {
            [SessionFrameworkKeys.AUTH_IMPERSONATION]: {
                impersonatorId: ADMIN.id,
                userId: ADA.id,
                startedAtMs: AuthTestWiring.FROZEN_AT.toEpochMilliseconds(),
                maxDurationMs: DEFAULT_TIME_LIMIT_MS,
                readOnly: true,
            },
        });

        const greeting = await (await openStream(admin)).firstEventData<StreamGreeting>();

        expect(greeting).toMatchObject({ userId: String(ADMIN.id), impersonatorId: null });
        expect(scenario.storedSessionOf(ADMIN.id).values[SessionFrameworkKeys.AUTH_IMPERSONATION]).toBeUndefined();
        expect(scenario.registry.openStreamCount).toBe(1);
    });

    const sessionChangingCalls: readonly (readonly [string, SessionChangingCall])[] = [
        ["impersonate()", {
            signedInAs: ADMIN.email,
            sessionUserId: ADMIN.id,
            prepare: async () => undefined,
            call: async (context) => await context.auth.impersonate(await Auth.findUserOrFail(ADA.id)),
        }],
        ["stopImpersonating()", {
            signedInAs: ADMIN.email,
            sessionUserId: ADMIN.id,
            prepare: async (scenario, client) => await scenario.impersonate(client, ADA.id),
            call: async (context) => await context.auth.stopImpersonating(),
        }],
        ["changePassword()", {
            signedInAs: ADA.email,
            sessionUserId: ADA.id,
            prepare: async (scenario) => AuthStatementAnswers.passwordWritten(scenario.wiring.database, NEW_STAMP),
            call: async (context) => await context.auth.changePassword({ currentPassword: PASSWORD, password: "a brand new passphrase" }),
        }],
        ["confirmEmailChange()", {
            signedInAs: ADA.email,
            sessionUserId: ADA.id,
            prepare: async (scenario) => await scenario.holdAdasEmailChangeReadyToConfirm(),
            call: async (context) => await context.auth.confirmEmailChange(EMAIL_CHANGE_CODE),
        }],
        ["authenticate(), signing in as another user", {
            signedInAs: ADA.email,
            sessionUserId: ADA.id,
            prepare: async () => undefined,
            call: async (context) => await context.auth.authenticate({ email: BOB.email, password: PASSWORD }),
        }],
        ["establishSession(), signing in as another user", {
            signedInAs: ADA.email,
            sessionUserId: ADA.id,
            prepare: async () => undefined,
            call: async (context) => await context.auth.establishSession(await Auth.findUserOrFail(BOB.id)),
        }],
    ];

    test.each(sessionChangingCalls)("%s, made inside the producer, is refused with the session's own SessionClosedError before it writes anything, and the stored session is left as it was, its lock included", async (_label, sessionChangingCall) =>
    {
        const scenario = await StreamScenario.create();
        const client = await scenario.signedIn(sessionChangingCall.signedInAs);

        await sessionChangingCall.prepare(scenario, client);

        // The producer starts only once the stream's body is read, so
        // what is stored here is the session as its request saved it.
        const stream = await scenario.openStreamMakingCall(client, sessionChangingCall.call);
        const storedBefore = scenario.storedSessionOf(sessionChangingCall.sessionUserId);
        const leaseBefore = scenario.wiring.sessionStore.storedLease(storedBefore.id);
        const sentBefore = scenario.wiring.database.statements().length;

        const report = await stream.firstEventData<ProducerCallReport>();

        expect(report.outcome).toBe("threw SessionClosedError");
        expect(writesSentSince(scenario.wiring.database, sentBefore)).toEqual([]);
        expect(scenario.storedSessionOf(sessionChangingCall.sessionUserId)).toEqual(storedBefore);
        expect(scenario.wiring.sessionStore.storedLease(storedBefore.id)).toEqual(leaseBefore);
        expect(scenario.registry.openStreamCount).toBe(1);
        expect(stream.isEnded).toBe(false);
    });
});

describe("ended at once, in this process", () =>
{
    test("its session signed out in the same process: ended at once, as a clean close after a final comment", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const stream = await openStream(ada);

        await stream.firstEventData<StreamGreeting>();

        const signedOut = await ada.send("POST", "/sign-out");

        expect(signedOut.response.status).toBe(204);
        expect(stream.isEnded).toBe(true);
        expect(await stream.ending()).toEqual({ text: ": session ended\n\n", closedCleanly: true });
    });

    test("forgotten once it has ended", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);

        await openStream(ada);
        await ada.send("POST", "/sign-out");

        expect(scenario.registry.openStreamCount).toBe(0);
    });

    test("the browser's reconnect, with the ended session's cookie, is answered with a 401", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const stream = await openStream(ada);

        await ada.send("POST", "/sign-out");

        const reconnect = await scenario.wiring.harness.send("/stream", {
            cookieHeader: stream.cookieHeader,
            headers: { "Accept": "application/json" },
        });

        expect(stream.cookieHeader).not.toBeNull();
        expect(reconnect.response.status).toBe(401);
    });

    test("another user's stream stays open when one user signs out", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const bob = await scenario.signedIn(BOB.email);
        const adasStream = await openStream(ada);
        const bobsStream = await openStream(bob);

        await ada.send("POST", "/sign-out");

        expect(adasStream.isEnded).toBe(true);
        expect(bobsStream.isEnded).toBe(false);
        expect(scenario.registry.openStreamCount).toBe(1);
    });

    test("its session revoked by the session manager in the same process: ended at once", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const stream = await openStream(ada);

        await scenario.sessionManager().revoke(scenario.storedSessionOf(ADA.id).id);

        expect(stream.isEnded).toBe(true);
        expect(await stream.ending()).toMatchObject({ closedCleanly: true });
    });

    test("every session of its user revoked by the session manager: each of the user's streams ends at once, and another user's stays open", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const adaElsewhere = await scenario.signedIn(ADA.email);
        const bob = await scenario.signedIn(BOB.email);
        const adasStream = await openStream(ada);
        const adasOtherStream = await openStream(adaElsewhere);
        const bobsStream = await openStream(bob);

        await scenario.sessionManager().revokeAllForUser(ADA.id);

        expect(adasStream.isEnded).toBe(true);
        expect(adasOtherStream.isEnded).toBe(true);
        expect(bobsStream.isEnded).toBe(false);
    });

    test("every session revoked by the session manager: every user's stream ends at once", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const bob = await scenario.signedIn(BOB.email);
        const adasStream = await openStream(ada);
        const bobsStream = await openStream(bob);

        await scenario.sessionManager().revokeEverySession();

        expect(adasStream.isEnded).toBe(true);
        expect(bobsStream.isEnded).toBe(true);
        expect(scenario.registry.openStreamCount).toBe(0);
        expect(await bobsStream.ending()).toMatchObject({ closedCleanly: true });
    });

    test("revoking every session of its user but one spares the stream of the session spared", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const spared = scenario.storedSessionOf(ADA.id);
        const adaElsewhere = await scenario.signedIn(ADA.email);
        const sparedStream = await openStream(ada);
        const otherStream = await openStream(adaElsewhere);

        await scenario.sessionManager().revokeAllForUser(ADA.id, { except: spared.id });

        expect(sparedStream.isEnded).toBe(false);
        expect(otherStream.isEnded).toBe(true);
    });

    test("its user deleted in the same process: ended at once, though revoking their sessions failed", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const stream = await openStream(ada);
        const revocationFailure = new Error("the session store refused the delete");

        scenario.wiring.sessionStore.failNext("deleteForUser", revocationFailure);
        answerDeletionOf(scenario.wiring.database, ADA.id);

        expect(await FailureCapture.rejection(async () => await scenario.wiring.auth.deleteUser(ADA.id))).toBe(revocationFailure);
        expect(stream.isEnded).toBe(true);
        expect(scenario.storedSessionsOf(ADA.id)).toHaveLength(1);
    });

    test("a change of password in the same process: the stream of the user's other session is ended at once", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const adaElsewhere = await scenario.signedIn(ADA.email);
        const otherSessionsStream = await openStream(adaElsewhere);

        AuthStatementAnswers.passwordWritten(scenario.wiring.database, NEW_STAMP);

        const changed = await ada.send("POST", "/change-password");

        expect(changed.response.status).toBe(204);
        expect(otherSessionsStream.isEnded).toBe(true);
    });

    test("a change of password in the same process: a stream on the session that changed it stays open, through two turns of the recheck", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const ownStream = await openStream(ada);

        AuthStatementAnswers.passwordWritten(scenario.wiring.database, NEW_STAMP);
        await ada.send("POST", "/change-password");

        expect(scenario.storedSessionOf(ADA.id).values[SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP]).toBe(NEW_STAMP);

        // The user's row now holds the new stamp, as the change wrote it.
        answerStampsReadWithStamp(scenario.wiring.database, ADA.id, NEW_STAMP);
        await scenario.registry.recheck();
        answerStampsReadWithStamp(scenario.wiring.database, ADA.id, NEW_STAMP);
        await scenario.registry.recheck();

        expect(ownStream.isEnded).toBe(false);
        expect(scenario.registry.openStreamCount).toBe(1);
    });

    test("Auth.changeEmail() signs the user out everywhere, which ends their open stream at once", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const stream = await openStream(ada);

        AuthStatementAnswers.addressWritten(scenario.wiring.database, NEW_STAMP);

        await scenario.wiring.auth.changeEmail(ADA.id, ADAS_NEW_EMAIL, { notifyPreviousAddress: false });

        expect(stream.isEnded).toBe(true);
    });

    test("a change of email address confirmed in the same process: the stream of the user's other session is ended at once, as the change signs that session out", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const adaElsewhere = await scenario.signedIn(ADA.email);
        const otherSessionsStream = await openStream(adaElsewhere);

        await scenario.holdAdasWaitingEmailChange();
        AuthStatementAnswers.addressWritten(scenario.wiring.database, NEW_STAMP);

        const confirmed = await ada.send("POST", "/confirm-email-change", { json: { code: EMAIL_CHANGE_CODE } });

        expect(confirmed.response.status).toBe(204);
        expect(otherSessionsStream.isEnded).toBe(true);
        expect(await otherSessionsStream.ending()).toMatchObject({ closedCleanly: true });
    });

    test("a change of email address confirmed in the same process: a stream on the session that confirmed it stays open through two turns of the recheck, though that session's id and stamp changed", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const ownStream = await openStream(ada);
        const tokenHashBefore = scenario.storedSessionOf(ADA.id).tokenHash;

        await scenario.holdAdasWaitingEmailChange();
        AuthStatementAnswers.addressWritten(scenario.wiring.database, NEW_STAMP);

        const confirmed = await ada.send("POST", "/confirm-email-change", { json: { code: EMAIL_CHANGE_CODE } });
        const confirmingSession = scenario.storedSessionOf(ADA.id);

        // The users table now holds Ada's row as the change left it: the
        // new address, verified, under the stamp the change wrote.
        scenario.wiring.database.replaceHeldRows(TestUsersTable.TABLE_NAME, [
            TestUsersTable.heldRow({ id: ADMIN.id, email: ADMIN.email, firstName: "Admin" }),
            TestUsersTable.heldRow({ id: ADA.id, email: ADAS_NEW_EMAIL, firstName: "Ada", emailVerifiedAt: AuthTestWiring.FROZEN_AT, sessionsInvalidatedStamp: NEW_STAMP }),
            TestUsersTable.heldRow({ id: BOB.id, email: BOB.email, firstName: "Bob" }),
        ]);
        await scenario.registry.recheck();
        await scenario.registry.recheck();

        expect(confirmed.response.status).toBe(204);
        expect(confirmingSession.tokenHash).not.toBe(tokenHashBefore);
        expect(confirmingSession.values[SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP]).toBe(NEW_STAMP);
        expect(ownStream.isEnded).toBe(false);
        expect(scenario.registry.openStreamCount).toBe(1);
    });

    test("stopping in the same process: the stream opened while it lasted is ended at once", async () =>
    {
        const scenario = await StreamScenario.create();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.impersonate(admin, ADA.id);

        const actingStream = await openStream(admin);

        await admin.send("POST", "/stop");

        expect(actingStream.isEnded).toBe(true);
    });

    test("stopping in the same process: the impersonator's own stream, opened before it began, stays open", async () =>
    {
        const scenario = await StreamScenario.create();
        const admin = await scenario.signedIn(ADMIN.email);
        const ownStream = await openStream(admin);

        await scenario.impersonate(admin, ADA.id);
        await openStream(admin);
        await admin.send("POST", "/stop");

        expect(ownStream.isEnded).toBe(false);
        expect(scenario.registry.openStreamCount).toBe(1);
    });

    test("a request that finds the impersonation past its time limit ends the stream opened under it at once", async () =>
    {
        const scenario = await StreamScenario.create();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.impersonate(admin, ADA.id, 5 * 60 * 1000);

        const actingStream = await openStream(admin);

        Clock.bind(new FrozenClock(AuthTestWiring.FROZEN_AT.plus({ milliseconds: 5 * 60 * 1000 })));
        await admin.send("GET", "/who");

        expect(actingStream.isEnded).toBe(true);
    });

    test("a stream opened while signed in as another user: ended at once when the other user is deleted in the same process", async () =>
    {
        const scenario = await StreamScenario.create();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.impersonate(admin, ADA.id);

        const actingStream = await openStream(admin);

        answerDeletionOf(scenario.wiring.database, ADA.id);
        await scenario.wiring.auth.deleteUser(ADA.id);

        expect(actingStream.isEnded).toBe(true);
    });

    test("streams: none is left registered once every one of them has ended or been closed", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const admin = await scenario.signedIn(ADMIN.email);

        await openStream(ada);
        await scenario.impersonate(admin, BOB.id);
        await openStream(admin);

        expect(scenario.registry.openStreamCount).toBe(2);

        await ada.send("POST", "/sign-out");
        await OpenedEventStream.closeEveryStream();

        expect(scenario.registry.openStreamCount).toBe(0);
    });
});

describe("the recheck of open streams", () =>
{
    test("a stream every check of which still passes stays open through a turn", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const stream = await openStream(ada);

        await scenario.registry.recheck();

        expect(stream.isEnded).toBe(false);
        expect(scenario.registry.openStreamCount).toBe(1);
    });

    test("a stream whose session is no longer stored, as a revocation through another process leaves it, is ended at the next turn", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const stream = await openStream(ada);

        await scenario.wiring.sessionStore.deleteById(scenario.storedSessionOf(ADA.id).id);

        expect(stream.isEnded).toBe(false);

        await scenario.registry.recheck();

        expect(stream.isEnded).toBe(true);
        expect(await stream.ending()).toMatchObject({ closedCleanly: true });
    });

    test("a stream whose session is now stored for another user is ended at the next turn", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const stream = await openStream(ada);

        scenario.wiring.sessionStore.seed({ ...scenario.storedSessionOf(ADA.id), userId: BOB.id });
        await scenario.registry.recheck();

        expect(stream.isEnded).toBe(true);
    });

    test("a stream whose user has no row, the session's row left behind, is ended at the next turn", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const stream = await openStream(ada);

        answerStampsReadWithoutUser(scenario.wiring.database, ADA.id);
        await scenario.registry.recheck();

        expect(stream.isEnded).toBe(true);
    });

    test("a stream whose user's stamp was replaced from another process, the session's row left behind, is ended at the next turn", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const stream = await openStream(ada);

        answerStampsReadWithStamp(scenario.wiring.database, ADA.id, NEW_STAMP);
        await scenario.registry.recheck();

        expect(stream.isEnded).toBe(true);
    });

    test("a stream whose session holds a stamp that is not of a stamp's shape is ended at the next turn, even when the user's row holds the same text", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const stream = await openStream(ada);

        scenario.storeSessionValues(scenario.storedSessionOf(ADA.id), { [SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP]: NEW_STAMP.toUpperCase() });
        answerStampsReadWithStamp(scenario.wiring.database, ADA.id, NEW_STAMP.toUpperCase());
        await scenario.registry.recheck();

        expect(stream.isEnded).toBe(true);
    });

    test("only the streams that fail a turn are ended: another user's stream goes on", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const bob = await scenario.signedIn(BOB.email);
        const adasStream = await openStream(ada);
        const bobsStream = await openStream(bob);

        answerStampsReadWithStamp(scenario.wiring.database, ADA.id, NEW_STAMP);
        await scenario.registry.recheck();

        expect(adasStream.isEnded).toBe(true);
        expect(bobsStream.isEnded).toBe(false);
    });

    test("a users read that fails rejects the turn and leaves every stream registered and open", async () =>
    {
        const scenario = await StreamScenario.create();
        const ada = await scenario.signedIn(ADA.email);
        const stream = await openStream(ada);
        const readFailure = new Error("the users table could not be read");

        scenario.wiring.database.failNextStatementContaining(USERS_STAMPS_READ, readFailure);

        expect(await FailureCapture.rejection(async () => await scenario.registry.recheck())).toBe(readFailure);
        expect(stream.isEnded).toBe(false);
        expect(scenario.registry.openStreamCount).toBe(1);
    });

    test("a stream opened while signed in as another user, every check of which still passes, stays open through a turn", async () =>
    {
        const scenario = await StreamScenario.create();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.impersonate(admin, ADA.id);

        const actingStream = await openStream(admin);

        await scenario.registry.recheck();

        expect(actingStream.isEnded).toBe(false);
    });

    test("a stream opened while signed in as another user: ended at the impersonation's time limit, with no request made and nothing read", async () =>
    {
        const scenario = await StreamScenario.create();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.impersonate(admin, ADA.id, 5 * 60 * 1000);

        const actingStream = await openStream(admin);

        Clock.bind(new FrozenClock(AuthTestWiring.FROZEN_AT.plus({ milliseconds: 5 * 60 * 1000 })));

        const sentBefore = scenario.wiring.database.statements().length;

        await scenario.registry.recheck();

        expect(actingStream.isEnded).toBe(true);
        expect(scenario.wiring.database.statements()).toHaveLength(sentBefore);
    });

    test("a stream opened while signed in as another user stays open one millisecond before its time limit", async () =>
    {
        const scenario = await StreamScenario.create();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.impersonate(admin, ADA.id, 5 * 60 * 1000);

        const actingStream = await openStream(admin);

        Clock.bind(new FrozenClock(AuthTestWiring.FROZEN_AT.plus({ milliseconds: 5 * 60 * 1000 - 1 })));
        await scenario.registry.recheck();

        expect(actingStream.isEnded).toBe(false);
    });

    test("a stream opened while signed in as another user: ended at the next turn when the rule changes its answer", async () =>
    {
        const scenario = await StreamScenario.create();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.impersonate(admin, ADA.id);

        const actingStream = await openStream(admin);

        scenario.impersonationRule.allows = () => false;
        await scenario.registry.recheck();

        expect(actingStream.isEnded).toBe(true);
    });

    test("a stream opened while signed in as another user: ended at the next turn when the rule throws, and the failure is logged on the Auth channel", async () =>
    {
        const scenario = await StreamScenario.create();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.impersonate(admin, ADA.id);

        const actingStream = await openStream(admin);

        scenario.impersonationRule.allows = () =>
        {
            throw new Error("the rule's own lookup failed");
        };
        await scenario.registry.recheck();

        const ruleFailures = (await recordsCapturedOnChannel(scenario.wiring.log, "Auth"))
            .filter((record) => record.message.includes("allowImpersonationWhen rule given to Auth.configure() threw"));

        expect(actingStream.isEnded).toBe(true);
        expect(ruleFailures).toHaveLength(1);
        expect(ruleFailures[0]?.context).toMatchObject({ impersonatorId: ADMIN.id, userId: ADA.id });
    });

    test("a stream opened while signed in as another user: ended at the next turn when the other user has no row", async () =>
    {
        const scenario = await StreamScenario.create();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.impersonate(admin, ADA.id);

        const actingStream = await openStream(admin);

        // The turn reads the impersonator's row and Ada's to ask the rule:
        // each read is answered without Ada's row, as once she is deleted.
        const withoutAdasRow = (answer: FakeOrmAnswer): FakeOrmAnswer => ({
            ...answer,
            rows: answer.rows.filter((row) => Object.values(row).includes(ADA.email) === false),
        });

        scenario.wiring.database
            .reshapeAnswerToNextStatementContaining(USER_ROW_BY_ID, withoutAdasRow)
            .reshapeAnswerToNextStatementContaining(USER_ROW_BY_ID, withoutAdasRow);
        await scenario.registry.recheck();

        expect(actingStream.isEnded).toBe(true);
    });

    test("a stream opened while signed in as another user: ended at the next turn when its session no longer records the impersonation, as a stop through another process leaves it", async () =>
    {
        const scenario = await StreamScenario.create();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.impersonate(admin, ADA.id);

        const actingStream = await openStream(admin);

        scenario.storeSessionValues(scenario.storedSessionOf(ADMIN.id), { [SessionFrameworkKeys.AUTH_IMPERSONATION]: undefined });
        await scenario.registry.recheck();

        expect(actingStream.isEnded).toBe(true);
    });

    test("a stream opened while signed in as another user: ended at the next turn when its session records a later impersonation than the one it was opened under", async () =>
    {
        const scenario = await StreamScenario.create();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.impersonate(admin, ADA.id);

        const actingStream = await openStream(admin);
        const record = scenario.storedSessionOf(ADMIN.id);
        const recordedImpersonation = record.values[SessionFrameworkKeys.AUTH_IMPERSONATION] as Readonly<Record<string, PlainDataValue>>;

        scenario.storeSessionValues(record, {
            [SessionFrameworkKeys.AUTH_IMPERSONATION]: { ...recordedImpersonation, startedAtMs: Number(recordedImpersonation["startedAtMs"]) + 1 },
        });
        await scenario.registry.recheck();

        expect(actingStream.isEnded).toBe(true);
    });

    test("a stream opened while signed in as another user: ended at the next turn when its session's record of it can no longer be read", async () =>
    {
        const scenario = await StreamScenario.create();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.impersonate(admin, ADA.id);

        const actingStream = await openStream(admin);

        scenario.storeSessionValues(scenario.storedSessionOf(ADMIN.id), { [SessionFrameworkKeys.AUTH_IMPERSONATION]: "not a record" });
        await scenario.registry.recheck();

        expect(actingStream.isEnded).toBe(true);
    });

    test("a users table with a uuid key: a stream is kept by a turn that finds it in order, and ended at the next turn once its user's stamp is replaced", async () =>
    {
        const adaUuid = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
        const scenario = await StreamScenario.create({
            sessions: { session: { userIdType: SessionUserIdType.Uuid } },
            userIds: { admin: "0b1e8c52-6d0a-4c4f-9d7e-2a3b4c5d6e7f", ada: adaUuid, bob: "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a" },
        });
        const ada = await scenario.signedIn(ADA.email);
        const stream = await openStream(ada);

        await scenario.registry.recheck();

        expect(stream.isEnded).toBe(false);

        answerStampsReadWithStamp(scenario.wiring.database, adaUuid, NEW_STAMP);
        await scenario.registry.recheck();

        expect(stream.isEnded).toBe(true);
    });
});

describe("the recheck's timer", () =>
{
    const RECHECK_INTERVAL_MS = AuthSettings.DEFAULT_STREAM_RECHECK_INTERVAL_MS;

    test("armed once, for auth.streams.recheckInterval, when the first stream is registered, however many follow, and lets the process exit", async () =>
    {
        await withRecordedTimers([], async (recorder) =>
        {
            const scenario = await StreamScenario.create();
            const ada = await scenario.signedIn(ADA.email);
            const bob = await scenario.signedIn(BOB.email);

            await openStream(ada);
            await openStream(bob);

            const recheckTimers = recorder.timersArmedFor(RECHECK_INTERVAL_MS);

            expect(recheckTimers).toHaveLength(1);
            expect(recheckTimers[0]?.handle.hasRef()).toBe(false);
        });
    });

    test("stopped when the last stream goes", async () =>
    {
        await withRecordedTimers([], async (recorder) =>
        {
            const scenario = await StreamScenario.create();
            const ada = await scenario.signedIn(ADA.email);

            await openStream(ada);
            await openStream(ada);
            await ada.send("POST", "/sign-out");

            expect(scenario.registry.openStreamCount).toBe(0);
            expect(recorder.timersArmedFor(RECHECK_INTERVAL_MS).map((timer) => timer.isCleared())).toEqual([true]);
        });
    });

    test("the module's shutdown forgets every stream and stops the timer, and leaves ending the streams themselves to the server", async () =>
    {
        await withRecordedTimers([], async (recorder) =>
        {
            const scenario = await StreamScenario.create();
            const ada = await scenario.signedIn(ADA.email);
            const stream = await openStream(ada);

            await scenario.wiring.authModule.shutdown(scenario.wiring.container);

            expect(scenario.registry.openStreamCount).toBe(0);
            expect(recorder.timersArmedFor(RECHECK_INTERVAL_MS).map((timer) => timer.isCleared())).toEqual([true]);
            expect(stream.isEnded).toBe(false);
        });
    });

    test("three failed turns in a row end every stream, after a warning for each of the first two, and the count of failed turns then starts again", async () =>
    {
        await withRecordedTimers([[RECHECK_INTERVAL_MS, 1]], async () =>
        {
            const scenario = await StreamScenario.create();
            const ada = await scenario.signedIn(ADA.email);
            const bob = await scenario.signedIn(BOB.email);

            const adasStream = await openStream(ada);
            const bobsStream = await openStream(bob);

            // Both streams are registered before any turn fails, so the
            // first three failed turns find both of them.
            scenario.wiring.database.failStatementsContaining(USERS_STAMPS_READ, new Error("the users table could not be read"));

            expect(await adasStream.ending()).toMatchObject({ closedCleanly: true });
            expect(await bobsStream.ending()).toMatchObject({ closedCleanly: true });

            const laterStream = await openStream(ada);

            expect(await laterStream.ending()).toMatchObject({ closedCleanly: true });

            const turnWarnings = (await recordsCapturedOnChannel(scenario.wiring.log, "Auth"))
                .filter((record) => record.message.includes("The recheck of open streams"))
                .map((record) => (record.context as Record<string, unknown>)["failedTurnsInARow"]);

            expect(turnWarnings).toEqual([1, 2, 3, 1, 2, 3]);
        });
    });

    test("with auth.streams.recheckInterval set to null, no timer is armed when a stream is registered", async () =>
    {
        await withRecordedTimers([], async (recorder) =>
        {
            const scenario = await StreamScenario.create({ auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, streams: { recheckInterval: null } } });
            const ada = await scenario.signedIn(ADA.email);
            const armedBefore = recorder.timersArmed().length;

            await openStream(ada);

            expect(scenario.registry.openStreamCount).toBe(1);
            expect(recorder.timersArmed()).toHaveLength(armedBefore);
        });
    });

    test("with auth.streams.recheckInterval set to null, production warns as the module boots", async () =>
    {
        const scenario = await StreamScenario.create({
            app: { environment: "production", url: "https://app.test" },
            auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, streams: { recheckInterval: null } },
        });

        const warnings = (await recordsCapturedOnChannel(scenario.wiring.log, "Auth"))
            .filter((record) => record.message.startsWith("auth.streams.recheckInterval is null"));

        expect(warnings).toHaveLength(1);
        expect(warnings[0]?.level).toBe(LogLevel.WARN);
    });

    test.each([
        ["outside production, with the recheck turned off", "local", null],
        ["in production, with the recheck on", "production", Duration.ofSeconds(30)],
    ])("%s, nothing is warned as the module boots", async (_label, environment, recheckInterval) =>
    {
        const scenario = await StreamScenario.create({
            app: { environment: environment, url: "https://app.test" },
            auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, streams: { recheckInterval: recheckInterval } },
        });

        const warnings = (await recordsCapturedOnChannel(scenario.wiring.log, "Auth"))
            .filter((record) => record.message.startsWith("auth.streams.recheckInterval is null"));

        expect(warnings).toEqual([]);
    });
});
