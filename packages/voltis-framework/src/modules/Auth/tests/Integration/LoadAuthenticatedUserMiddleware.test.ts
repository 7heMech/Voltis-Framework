import { describe, expect, test } from "bun:test";
import { ImpersonationEndReason } from "@voltis/modules/Auth/Enums/ImpersonationEndReason";
import { SignInMethod } from "@voltis/modules/Auth/Enums/SignInMethod";
import { ImpersonationEndedEvent } from "@voltis/modules/Auth/Events/ImpersonationEndedEvent";
import { UserSignedInEvent } from "@voltis/modules/Auth/Events/UserSignedInEvent";
import { LoadAuthenticatedUserMiddleware } from "@voltis/modules/Auth/Middleware/LoadAuthenticatedUserMiddleware";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";
import type { PlainDataValue } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { flushTestLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { SentRequest } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";
import type { SeededSession } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * `LoadAuthenticatedUserMiddleware`, through the real kernel: who a
 * request belongs to, read from its session and the users table. It is
 * what makes a session stop working when its user is gone or was
 * signed out everywhere, so this file pins that a guest costs no read,
 * that a signed-in session costs one read by primary key that never
 * names the hash, that a session whose user has no live row, or whose
 * stored stamp is not the user's, is ended and its row deleted by the
 * verb each ending calls for, that a stored stamp of the wrong shape is
 * never read as no stamp, that a session another request holds the lock
 * of is left in place, and that a read that fails fails the request
 * rather than signing the visitor out. It also pins how the loader ends
 * an impersonation the session records: at its time limit before any
 * read, with a record naming another impersonator, and with its session.
 */

const ADA_ID = 1;
const GRACE_ID = 2;

/** A stamp of a stamp's shape that is not the one `heldRow()` gives a user. */
const OTHER_STAMP = "00000000-0000-0000-0000-000000000000";

/** An hour, in milliseconds: how long the stored impersonations below may last. */
const ONE_HOUR_MS = 3_600_000;

/** An app value the session holds, stored under its schema's namespace. */
const STORED_NOTE = { "loader_cases.note": "kept while it lasted" };

/** A lock owner of the shape the session store takes: a uuid. */
const ANOTHER_REQUESTS_LOCK_OWNER = "8d5e0c1a-2b3c-4d5e-8f60-718293a4b5c6";

/** Who the request belongs to, as the loader found it. */
function whoAmI(context: RouteContext): HttpResponse
{
    return context.response.json({
        user: context.user === null ? null : TestUsersTable.rowOf(context.user).email,
        isAuthenticated: context.auth.isAuthenticated,
        isImpersonating: context.auth.isImpersonating,
        hasAuth: context.hasAuth(),
    });
}

/** Makes the posted user the session's user through `context.session` itself, as an app's own sign-up code might. */
async function attachDirectly(context: RouteContext): Promise<HttpResponse>
{
    context.session.attachUser((await context.request.json<{ userId: SessionUserId }>()).userId);

    return context.response.noContent();
}

/** A wiring whose users table holds Ada and Grace, with the routes that read who is signed in. */
async function wiringWithUsers(options: AuthTestWiringOptions = {}): Promise<AuthTestWiring>
{
    const wiring = await AuthTestWiring.create(options);

    wiring.database.hold(TestUsersTable.TABLE_NAME, [
        TestUsersTable.heldRow({ id: ADA_ID, email: "ada@example.test" }),
        TestUsersTable.heldRow({ id: GRACE_ID, email: "grace@example.test", firstName: "Grace" }),
    ]);
    wiring.webRoute("GET", "/whoami", whoAmI);
    wiring.webRoute("POST", "/attach-directly", attachDirectly);

    return wiring;
}

/**
 * A session the in-memory store holds for `userId`, as an earlier
 * sign-in left it, holding `stamp` as the stamp it was established
 * under, or no stamp when `stamp` is `undefined`.
 */
async function storedSessionOf(wiring: AuthTestWiring, userId: SessionUserId, stamp: PlainDataValue | undefined): Promise<SeededSession>
{
    return await wiring.sessionWiring.withSession({
        userId: userId,
        values: stamp === undefined ? {} : { [SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP]: stamp },
    });
}

/**
 * A session the in-memory store holds for `sessionUserId`, established
 * under the user's stamp and holding the app's own note, which records
 * that `impersonatorId` signed in as `userId` `startedHoursAgo` hours
 * before the frozen clock's time, for at most an hour.
 */
async function storedImpersonatingSessionOf(
    wiring: AuthTestWiring,
    sessionUserId: SessionUserId,
    impersonation: { readonly impersonatorId: SessionUserId; readonly userId: SessionUserId; readonly startedHoursAgo: number }
): Promise<SeededSession>
{
    return await wiring.sessionWiring.withSession({
        userId: sessionUserId,
        values: {
            ...STORED_NOTE,
            [SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP]: TestUsersTable.STORED_STAMP,
            [SessionFrameworkKeys.AUTH_IMPERSONATION]: {
                impersonatorId: impersonation.impersonatorId,
                userId: impersonation.userId,
                startedAtMs: AuthTestWiring.FROZEN_AT.toEpochMilliseconds() - (impersonation.startedHoursAgo * ONE_HOUR_MS),
                maxDurationMs: ONE_HOUR_MS,
                readOnly: true,
            },
        },
    });
}

/** Sends `GET /whoami` with the cookie of `session`, asking for JSON. */
async function whoIsBehind(wiring: AuthTestWiring, session: SeededSession): Promise<SentRequest>
{
    return await wiring.harness.send("/whoami", { cookieHeader: session.cookieHeader, headers: { Accept: "application/json" } });
}

/** The statements sent to the users table, in order. */
function readsOfUsers(wiring: AuthTestWiring): ReturnType<AuthTestWiring["database"]["statements"]>
{
    return wiring.database.statements().filter((statement) => statement.text.includes('from "users"'));
}

AuthTestWiring.installIsolation();

describe("LoadAuthenticatedUserMiddleware — a guest", () =>
{
    test("a guest's request goes on with no user, and the request's sign-in state has started", async () =>
    {
        const wiring = await wiringWithUsers();

        const seen = await wiring.client().send("GET", "/whoami");

        expect(seen.response.status).toBe(200);
        expect(await seen.response.json()).toEqual({ user: null, isAuthenticated: false, isImpersonating: false, hasAuth: true });
    });

    test("a guest's request reads nothing from the users table, with no session and with a stored guest session", async () =>
    {
        const wiring = await wiringWithUsers();
        const client = wiring.client();

        await client.send("GET", "/whoami");
        await client.fetchCsrfToken();
        await client.send("GET", "/whoami");

        expect(wiring.database.statements()).toEqual([]);
    });
});

describe("LoadAuthenticatedUserMiddleware — a signed-in session", () =>
{
    test("reads its user once, by primary key, on the write side, and never names the password hash", async () =>
    {
        const wiring = await wiringWithUsers();
        const session = await storedSessionOf(wiring, ADA_ID, TestUsersTable.STORED_STAMP);

        const seen = await whoIsBehind(wiring, session);

        expect(await seen.response.json()).toMatchObject({ user: "ada@example.test", isAuthenticated: true });
        expect(readsOfUsers(wiring).map((statement) => [statement.side, statement.parameters[0]])).toEqual([["write", ADA_ID]]);
        expect(readsOfUsers(wiring)[0]?.text).toContain('where "users"."id" = $1');
        expect(readsOfUsers(wiring)[0]?.text).not.toContain("password_hash");
    });

    test("runs once for a request, so a route that lists it twice reads the user once", async () =>
    {
        const wiring = await wiringWithUsers();

        wiring.webRoute("GET", "/whoami-twice", whoAmI).middleware(LoadAuthenticatedUserMiddleware);

        const session = await storedSessionOf(wiring, ADA_ID, TestUsersTable.STORED_STAMP);

        await wiring.harness.send("/whoami-twice", { cookieHeader: session.cookieHeader, headers: { Accept: "application/json" } });

        expect(readsOfUsers(wiring)).toHaveLength(1);
    });

    test("a session with a user and no stamp, as an app's own attachUser() leaves it, is given the stamp the user's row holds, and goes on", async () =>
    {
        const wiring = await wiringWithUsers();
        const session = await storedSessionOf(wiring, ADA_ID, undefined);

        const seen = await whoIsBehind(wiring, session);
        const storedValues = wiring.sessionWiring.driver.storedRecord(session.record.id)?.values ?? {};

        expect(await seen.response.json()).toMatchObject({ user: "ada@example.test" });
        expect(storedValues[SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP]).toBe(TestUsersTable.STORED_STAMP);
    });

    test("a user attached through context.session is reported as a direct sign-in, and the next request loads that user", async () =>
    {
        const wiring = await wiringWithUsers();
        const client = wiring.client();

        await client.send("POST", "/attach-directly", { json: { userId: GRACE_ID } });

        const signedInEvent = wiring.events.onlyEventOf(UserSignedInEvent);
        const nextRequest = await client.send("GET", "/whoami");

        expect([signedInEvent.userId, signedInEvent.method]).toEqual([GRACE_ID, SignInMethod.Direct]);
        expect(await nextRequest.response.json()).toMatchObject({ user: "grace@example.test" });
    });

    test("a read of the user that fails fails the request, and leaves the session signed in rather than signing the visitor out", async () =>
    {
        const wiring = await wiringWithUsers();
        const session = await storedSessionOf(wiring, ADA_ID, TestUsersTable.STORED_STAMP);

        wiring.database.failNextStatementContaining('from "users"', new Error("The database could not be reached."));

        const failed = await whoIsBehind(wiring, session);

        expect(failed.response.status).toBe(500);
        expect(wiring.sessionWiring.driver.storedRecord(session.record.id)?.userId).toBe(ADA_ID);
        expect(failed.sessionSetCookie ?? "").not.toMatch(/Max-Age=0/u);
    });
});

describe("LoadAuthenticatedUserMiddleware — a session whose user has no live row", () =>
{
    test("goes on as a guest, its row is deleted by its id and its cookie expired", async () =>
    {
        const wiring = await wiringWithUsers();
        const session = await storedSessionOf(wiring, 7, TestUsersTable.STORED_STAMP);
        const driver = wiring.sessionWiring.driver;

        const seen = await whoIsBehind(wiring, session);

        expect(await seen.response.json()).toMatchObject({ user: null, isAuthenticated: false });
        expect(driver.storedRecord(session.record.id)).toBeNull();
        expect([driver.callsOf("deleteById"), driver.callsOf("deleteUnlessReplacedOrLocked")]).toEqual([1, 0]);
        expect(seen.sessionSetCookie).toMatch(/Max-Age=0/u);
    });

    test("a session row holding a user id the key could never hold is ended the same way, with no read of the users table", async () =>
    {
        const wiring = await wiringWithUsers();
        const session = await storedSessionOf(wiring, "not-an-id" as SessionUserId, TestUsersTable.STORED_STAMP);

        const seen = await whoIsBehind(wiring, session);

        expect(await seen.response.json()).toMatchObject({ user: null });
        expect(readsOfUsers(wiring)).toEqual([]);
        expect(wiring.sessionWiring.driver.storedRecord(session.record.id)).toBeNull();
    });

    test("on a users table with soft deletes, the read asks for a live row only", async () =>
    {
        const wiring = await wiringWithUsers({ usersTable: TestUsersTable.withSoftDeletes });
        const session = await storedSessionOf(wiring, ADA_ID, TestUsersTable.STORED_STAMP);

        await whoIsBehind(wiring, session);

        expect(readsOfUsers(wiring)[0]?.text).toContain('"users"."deleted_at" is null');
    });

    test("a user retired while signed in: with no live row found, the request goes on as a guest and the session is ended", async () =>
    {
        const wiring = await wiringWithUsers({ usersTable: TestUsersTable.withSoftDeletes });

        wiring.database.hold(TestUsersTable.TABLE_NAME, [TestUsersTable.heldRow({ id: 9, email: "retired@example.test", deletedAt: Instant.fromIso("2026-11-01T00:00:00.000Z") })]);

        const session = await storedSessionOf(wiring, 9, TestUsersTable.STORED_STAMP);

        // The fake answers by the first comparison only; Postgres applies
        // the soft-delete condition the read carries, and finds no row.
        wiring.database.answerNoRowsToNextStatementContaining('where "users"."id" = $1');

        const seen = await whoIsBehind(wiring, session);

        expect(await seen.response.json()).toMatchObject({ user: null });
        expect(wiring.sessionWiring.driver.storedRecord(session.record.id)).toBeNull();
    });
});

describe("LoadAuthenticatedUserMiddleware — the stamp a session was established under", () =>
{
    test("a session made before its user was signed out everywhere is ended at its next request: a guest, its row deleted unless replaced or locked, and its cookie dropped", async () =>
    {
        const wiring = await wiringWithUsers();
        const session = await storedSessionOf(wiring, ADA_ID, OTHER_STAMP);
        const driver = wiring.sessionWiring.driver;

        const seen = await whoIsBehind(wiring, session);

        expect(await seen.response.json()).toMatchObject({ user: null, isAuthenticated: false });
        expect(driver.storedRecord(session.record.id)).toBeNull();
        expect([driver.callsOf("deleteUnlessReplacedOrLocked"), driver.callsOf("deleteById")]).toEqual([1, 0]);
        expect(seen.sessionSetCookie).toMatch(/Max-Age=0/u);
    });

    test("an out-of-date session whose lock another request holds is left in place, and this request is a guest that changes nothing", async () =>
    {
        // A change of password holds the session's lock between writing the
        // user's row and saving the session; a request read in that window
        // must not delete the session the change is about to save.
        const wiring = await wiringWithUsers();
        const session = await storedSessionOf(wiring, ADA_ID, OTHER_STAMP);
        const driver = wiring.sessionWiring.driver;

        await driver.acquireLock(session.record.id, session.record.tokenHash, ANOTHER_REQUESTS_LOCK_OWNER, Clock.now(), Clock.now().plus({ seconds: 30 }));

        const seen = await whoIsBehind(wiring, session);

        expect(await seen.response.json()).toMatchObject({ user: null });
        expect(driver.storedRecord(session.record.id)?.userId).toBe(ADA_ID);
        expect(seen.sessionSetCookie ?? "").not.toMatch(/Max-Age=0/u);
    });

    test.each([
        { label: "a number", stamp: 7 },
        { label: "a number written as text", stamp: "7" },
        { label: "text that is no uuid", stamp: "not-a-uuid" },
        { label: "a uuid in capitals, which the database never writes", stamp: TestUsersTable.STORED_STAMP.toUpperCase() },
        { label: "a uuid in braces", stamp: `{${TestUsersTable.STORED_STAMP}}` },
        { label: "the user's own stamp with a line break after it", stamp: `${TestUsersTable.STORED_STAMP}\n` },
        { label: "an empty text", stamp: "" },
        { label: "null", stamp: null },
        { label: "an object", stamp: { stamp: TestUsersTable.STORED_STAMP } },
        { label: "a list", stamp: [TestUsersTable.STORED_STAMP] },
    ])("a stored stamp that is $label is never read as no stamp: the session is ended", async ({ stamp }) =>
    {
        const wiring = await wiringWithUsers();
        const session = await storedSessionOf(wiring, ADA_ID, stamp);

        const seen = await whoIsBehind(wiring, session);

        expect(await seen.response.json()).toMatchObject({ user: null, isAuthenticated: false });
        expect(wiring.sessionWiring.driver.storedRecord(session.record.id)).toBeNull();
    });

    test("a stored stamp that is not the text of a UUID is warned of on the Auth channel, naming the session and where the stamp is kept", async () =>
    {
        const wiring = await wiringWithUsers();
        const session = await storedSessionOf(wiring, ADA_ID, "7");

        await whoIsBehind(wiring, session);
        await flushTestLogger();

        const warnings = wiring.log.records().filter((record) => record.channel === "Auth" && record.level === LogLevel.WARN);

        expect(warnings).toHaveLength(1);
        expect(warnings[0]?.message).toContain("is not the text of a UUID");
        expect(warnings[0]?.context).toEqual({
            sessionId: session.record.id,
            userId: ADA_ID,
            storedUnder: SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP,
        });
    });
});

describe("LoadAuthenticatedUserMiddleware — an impersonation the session records", () =>
{
    test("one past its time limit is ended before any read of the other user's row, and the request is the impersonator's", async () =>
    {
        const wiring = await wiringWithUsers();
        const session = await storedImpersonatingSessionOf(wiring, ADA_ID, { impersonatorId: ADA_ID, userId: GRACE_ID, startedHoursAgo: 2 });

        const seen = await whoIsBehind(wiring, session);

        expect(await seen.response.json()).toMatchObject({ user: "ada@example.test", isImpersonating: false });
        expect(readsOfUsers(wiring).map((statement) => statement.parameters[0])).toEqual([ADA_ID]);
        expect(wiring.events.onlyEventOf(ImpersonationEndedEvent).reason).toBe(ImpersonationEndReason.TimeLimit);
    });

    test("one that ends by itself takes with it the values the app stored in the session while it lasted", async () =>
    {
        const wiring = await wiringWithUsers();
        const session = await storedImpersonatingSessionOf(wiring, ADA_ID, { impersonatorId: ADA_ID, userId: GRACE_ID, startedHoursAgo: 2 });

        await whoIsBehind(wiring, session);

        const storedSessions = wiring.sessionWiring.driver.storedRecords();

        expect(storedSessions.map((record) => [record.userId, SessionTestWiring.applicationValuesOf(record)])).toEqual([[ADA_ID, {}]]);
        expect(storedSessions[0]?.values[SessionFrameworkKeys.AUTH_IMPERSONATION]).toBeUndefined();
    });

    test("a record naming an impersonator who is not the session's user is removed and warned of, and the request is the session's own user's", async () =>
    {
        const wiring = await wiringWithUsers();
        const session = await storedImpersonatingSessionOf(wiring, ADA_ID, { impersonatorId: 3, userId: GRACE_ID, startedHoursAgo: 0 });

        const seen = await whoIsBehind(wiring, session);

        await flushTestLogger();

        const warnings = wiring.log.records().filter((record) => record.channel === "Auth" && record.level === LogLevel.WARN);

        expect(await seen.response.json()).toMatchObject({ user: "ada@example.test", isImpersonating: false });
        expect(readsOfUsers(wiring).map((statement) => statement.parameters[0])).toEqual([ADA_ID]);
        expect(wiring.sessionWiring.driver.storedRecord(session.record.id)?.values[SessionFrameworkKeys.AUTH_IMPERSONATION]).toBeUndefined();
        expect(warnings.map((record) => record.message)).toEqual([expect.stringContaining("names a different impersonator")]);
    });

    test("one recorded on a session whose user has no row is reported as ended with its session, and the request is a guest's", async () =>
    {
        const wiring = await wiringWithUsers();
        const session = await storedImpersonatingSessionOf(wiring, 7, { impersonatorId: 7, userId: GRACE_ID, startedHoursAgo: 0 });

        const seen = await whoIsBehind(wiring, session);
        const endedEvent = wiring.events.onlyEventOf(ImpersonationEndedEvent);

        expect(await seen.response.json()).toMatchObject({ user: null, isImpersonating: false });
        expect([endedEvent.impersonatorId, endedEvent.userId, endedEvent.reason]).toEqual([7, GRACE_ID, ImpersonationEndReason.SessionEnded]);
        expect(wiring.sessionWiring.driver.storedRecord(session.record.id)).toBeNull();
    });
});
