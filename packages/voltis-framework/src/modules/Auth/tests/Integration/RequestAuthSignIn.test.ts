import { describe, expect, test } from "bun:test";
import { SignInFailureReason } from "#voltis/modules/Auth/Enums/SignInFailureReason";
import { SignInMethod } from "#voltis/modules/Auth/Enums/SignInMethod";
import { UserNotFoundError } from "#voltis/modules/Auth/Errors/UserNotFoundError";
import { SignInFailedEvent } from "#voltis/modules/Auth/Events/SignInFailedEvent";
import { UserSignedInEvent } from "#voltis/modules/Auth/Events/UserSignedInEvent";
import { UserSignedOutEvent } from "#voltis/modules/Auth/Events/UserSignedOutEvent";
import { InvalidCredentialsException } from "#voltis/modules/Auth/Exceptions/InvalidCredentialsException";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { Hash } from "#voltis/modules/Hashing/Hash";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { RouteContext, RouteHandler } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { getGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { CsrfTokenMask } from "#voltis/modules/Session/Csrf/CsrfTokenMask";
import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import { SessionSchema } from "#voltis/modules/Session/SessionSchema";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { AuthStatementAnswers } from "#voltis/modules/Testing/Internal/Auth/AuthStatementAnswers";
import type { SignedInClient } from "#voltis/modules/Testing/Internal/Auth/SignedInClient";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { CountingHashManager } from "#voltis/modules/Testing/Internal/Hashing/CountingHashManager";
import { hashingConfig } from "#voltis/modules/Testing/Internal/Hashing/HashingFixtureDefaults";
import { SessionKernelHarness } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import type { SentRequest } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";

/**
 * Signing a user in on a request: `context.auth.authenticate()`,
 * `tryAuthenticate()`, `establishSession()` and `intendedPath()`, driven
 * through the real kernel with the web group's middleware. A sign-in is
 * where an attacker learns which addresses have accounts, plants a
 * session ID, or sends a user on to another site, so this file pins that
 * every failed sign-in gets one answer after one hash verification, run
 * against a hash that makes it do real work (the decoy, where the user
 * has no hash that can be read), that a sign-in another site's page
 * posts is refused, that a sign-in gives the session a new ID and CSRF
 * token under the stamp read with the password, that an outdated hash is
 * replaced only under the hash that was verified, and that `next` is
 * followed only when it is a path inside the app. The cost of a failed
 * sign-in, measured, is behind the slow gate.
 */

const PASSWORD = "correct horse battery staple";

const WRONG_PASSWORD = "not the password at all";

/** The users the fake database holds, by id. */
const ADA_ID = 1;
const GRACE_ID = 2;
const BROKEN_ID = 3;
const NO_PASSWORD_ID = 4;

/** A stamp of a stamp's shape that is not the one `heldRow()` gives a user. */
const REPLACED_STAMP = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const E_ACUTE = "\u00E9";
const E_THEN_COMBINING_ACUTE = "e\u0301";
const FULL_WIDTH_A = "\uFF21";

/** An app value a guest or a user keeps in the session, to see what a sign-in carries over. */
const SignInCasesSession = SessionSchema.define("sign_in_cases", { note: SessionSchema.value<string>() });

const slowTest = test.skipIf(slowTestsEnabled() === false);

/** The sign-in route: signs in with the posted address and password, and answers the id and where to go next. */
async function signIn(context: RouteContext): Promise<HttpResponse>
{
    const credentials = await context.request.json<Record<string, unknown>>();
    const user = await context.auth.authenticate(credentials as never);

    return context.response.json({
        id: TestUsersTable.rowOf(user).id,
        next: await context.auth.intendedPath("/home"),
        signInMethod: context.auth.signInMethod,
    });
}

/** The route that signs in through `tryAuthenticate()`, and answers what the `Result` held. */
async function trySignIn(context: RouteContext): Promise<HttpResponse>
{
    const credentials = await context.request.json<Record<string, unknown>>();
    const result = await context.auth.tryAuthenticate(credentials as never);

    return context.response.json({
        ok: result.ok,
        isInvalidCredentials: result.ok === false && result.error instanceof InvalidCredentialsException,
        user: context.user === null ? null : TestUsersTable.rowOf(context.user).id,
        signInMethod: context.auth.signInMethod,
    });
}

/** A route that signs in the user whose id is posted, through `establishSession()`, keeping every failure in `failures`. */
function establishRecordingFailuresIn(failures: unknown[]): RouteHandler
{
    return async function establish(context: RouteContext): Promise<HttpResponse>
    {
        const input = await context.request.json<Record<string, unknown>>();

        try
        {
            const user = await context.auth.establishSession(input as never);

            return context.response.json({ id: TestUsersTable.rowOf(user).id, sessionUserId: context.session.userId });
        }
        catch (failure)
        {
            failures.push(failure);

            return context.response.json({ refused: true });
        }
    };
}

/** Who the request's session belongs to, as the loader found it. */
function whoAmI(context: RouteContext): HttpResponse
{
    return context.response.json({
        user: context.user === null ? null : TestUsersTable.rowOf(context.user).email,
        note: context.session.get(SignInCasesSession.note) ?? null,
    });
}

/** A page a guest asks for before signing in, which answers with what its query held. */
function showDashboard(context: RouteContext): HttpResponse
{
    return context.response.json({ tab: context.request.query.get("tab") ?? null });
}

async function keepNote(context: RouteContext): Promise<HttpResponse>
{
    context.session.put(SignInCasesSession.note, (await context.request.json<{ note: string }>()).note);

    return context.response.noContent();
}

/**
 * A wiring whose users table holds Ada and Grace, each with `PASSWORD`,
 * a user whose stored hash cannot be read and one with no password, with
 * the sign-in routes in the web group and the hash counts set back to
 * none.
 */
async function wiringWithUsers(options: AuthTestWiringOptions = {}): Promise<AuthTestWiring>
{
    const wiring = await AuthTestWiring.create(options);
    const passwordHash = await wiring.hashes.make(PASSWORD);

    wiring.database.hold(TestUsersTable.TABLE_NAME, [
        TestUsersTable.heldRow({ id: ADA_ID, email: "ada@example.test", passwordHash: passwordHash }),
        TestUsersTable.heldRow({ id: GRACE_ID, email: "grace@example.test", firstName: "Grace", passwordHash: passwordHash }),
        TestUsersTable.heldRow({ id: BROKEN_ID, email: "broken@example.test", firstName: "Broken", passwordHash: "not-a-hash" }),
        TestUsersTable.heldRow({ id: NO_PASSWORD_ID, email: "nopass@example.test", firstName: "NoPass", passwordHash: null }),
    ]);

    wiring.webRoute("POST", "/sign-in", signIn);
    wiring.webRoute("POST", "/try-sign-in", trySignIn);
    wiring.webRoute("GET", "/whoami", whoAmI);
    wiring.webRoute("POST", "/note", keepNote);
    wiring.authRoute("GET", "/dashboard", showDashboard);
    wiring.hashes.resetCounts();

    return wiring;
}

/** Who the session behind `cookieHeader` belongs to now, read through a request that sends only that cookie. */
async function userBehindCookie(wiring: AuthTestWiring, cookieHeader: string): Promise<unknown>
{
    const sent = await wiring.harness.send("/whoami", { cookieHeader: cookieHeader, headers: { Accept: "application/json" } });

    return ((await sent.response.json()) as { user: unknown }).user;
}

/** Who `client`'s session belongs to now. */
async function userSeenBy(client: SignedInClient): Promise<unknown>
{
    return ((await (await client.send("GET", "/whoami")).response.json()) as { user: unknown }).user;
}

/** A failed sign-in's answer, without the request id, which differs for every request. */
async function answerWithoutRequestId(sent: SentRequest): Promise<Record<string, unknown>>
{
    const answer = await sent.response.json() as Record<string, unknown>;

    return Object.fromEntries(Object.entries(answer).filter(([field]) => field !== "requestId"));
}

/** A hash of `password` made under argon2id settings older than the ones the wiring hashes with. */
async function hashUnderOlderSettings(password: string): Promise<string>
{
    const olderSettings = CountingHashManager.create({ ...hashingConfig, argon2id: { ...hashingConfig.argon2id, timeCost: 1 } });

    return await olderSettings.make(password);
}

/** One way a sign-in can fail: what is posted, and what `SignInFailedEvent` reports for it. */
type FailedSignIn = {
    readonly label: string;
    readonly credentials: Readonly<Record<string, unknown>>;
    readonly reason: SignInFailureReason;
    readonly userId: number | null;
    readonly emailAddress: string | null;
};

/** Each way a sign-in with an address and a password can fail, with what `SignInFailedEvent` reports for it. */
const FAILED_SIGN_INS: FailedSignIn[] = [
    { label: "a wrong password", credentials: { email: "ada@example.test", password: WRONG_PASSWORD }, reason: SignInFailureReason.WrongPassword, userId: ADA_ID, emailAddress: "ada@example.test" },
    { label: "an address nobody has", credentials: { email: "nobody@example.test", password: PASSWORD }, reason: SignInFailureReason.UnknownAddress, userId: null, emailAddress: "nobody@example.test" },
    { label: "a stored hash that cannot be read", credentials: { email: "broken@example.test", password: PASSWORD }, reason: SignInFailureReason.UnreadableHash, userId: BROKEN_ID, emailAddress: "broken@example.test" },
    { label: "an account with no password", credentials: { email: "nopass@example.test", password: PASSWORD }, reason: SignInFailureReason.NoPassword, userId: NO_PASSWORD_ID, emailAddress: "nopass@example.test" },
    { label: "text that is no address", credentials: { email: "not an address", password: PASSWORD }, reason: SignInFailureReason.UnknownAddress, userId: null, emailAddress: null },
    { label: "an empty address", credentials: { email: "", password: PASSWORD }, reason: SignInFailureReason.UnknownAddress, userId: null, emailAddress: null },
    { label: "an address that is not text", credentials: { email: 42, password: PASSWORD }, reason: SignInFailureReason.UnknownAddress, userId: null, emailAddress: null },
    { label: "an address holding a control character", credentials: { email: "ada\u0000@example.test", password: PASSWORD }, reason: SignInFailureReason.UnknownAddress, userId: null, emailAddress: null },
    { label: "an address holding a non-ASCII letter", credentials: { email: `ad${E_ACUTE}@example.test`, password: PASSWORD }, reason: SignInFailureReason.UnknownAddress, userId: null, emailAddress: null },
    { label: "an address holding a lone surrogate", credentials: { email: "ada\uD800@example.test", password: PASSWORD }, reason: SignInFailureReason.UnknownAddress, userId: null, emailAddress: null },
    { label: "an address one byte over 254", credentials: { email: `${"a".repeat(64)}@${"b".repeat(185)}.test`, password: PASSWORD }, reason: SignInFailureReason.UnknownAddress, userId: null, emailAddress: null },
    { label: "a password that is not text", credentials: { email: "ada@example.test", password: 12345 }, reason: SignInFailureReason.WrongPassword, userId: ADA_ID, emailAddress: "ada@example.test" },
    { label: "no password at all", credentials: { email: "ada@example.test" }, reason: SignInFailureReason.WrongPassword, userId: ADA_ID, emailAddress: "ada@example.test" },
    { label: "an empty password", credentials: { email: "ada@example.test", password: "" }, reason: SignInFailureReason.WrongPassword, userId: ADA_ID, emailAddress: "ada@example.test" },
    { label: "the password with a lone surrogate after it", credentials: { email: "ada@example.test", password: `${PASSWORD}\uD800` }, reason: SignInFailureReason.WrongPassword, userId: ADA_ID, emailAddress: "ada@example.test" },
];

AuthTestWiring.installIsolation();

describe("context.auth.authenticate() — a sign-in that succeeds", () =>
{
    test("answers the user it signed in after verifying exactly one password, so a sign-in costs what a failed one costs", async () =>
    {
        const wiring = await wiringWithUsers();

        const signedIn = await wiring.client().signIn("/sign-in", "ada@example.test", PASSWORD);

        expect(signedIn.response.status).toBe(200);
        expect(await signedIn.response.json()).toMatchObject({ id: ADA_ID, signInMethod: SignInMethod.Password });
        expect(wiring.hashes.verificationCount).toBe(1);
    });

    test("an address with white space at each end is trimmed, and signs its user in", async () =>
    {
        const wiring = await wiringWithUsers();

        const signedIn = await wiring.client().signIn("/sign-in", "  ada@example.test\t", PASSWORD);

        expect(signedIn.response.status).toBe(200);
        expect(await signedIn.response.json()).toMatchObject({ id: ADA_ID });
    });

    test("gives the session a new ID, so the cookie the visitor held before signing in never reaches the signed-in session", async () =>
    {
        // Session fixation: an ID planted before the sign-in must not name
        // the session the sign-in makes.
        const wiring = await wiringWithUsers();
        const client = wiring.client();
        const guestCookie = SessionKernelHarness.cookieHeaderOf(await client.fetchCsrfToken());

        const signedIn = await client.signIn("/sign-in", "ada@example.test", PASSWORD);

        expect(SessionKernelHarness.cookieHeaderOf(signedIn)).not.toBe(guestCookie);
        expect(await userBehindCookie(wiring, SessionKernelHarness.cookieHeaderOf(signedIn))).toBe("ada@example.test");
        expect(await userBehindCookie(wiring, guestCookie)).toBeNull();
    });

    test("gives the session a new CSRF token, so a token read before signing in is refused afterwards", async () =>
    {
        const wiring = await wiringWithUsers();
        const client = wiring.client();

        await client.fetchCsrfToken();

        const tokenAsGuest = client.csrfToken as string;

        await client.signIn("/sign-in", "ada@example.test", PASSWORD);

        const refused = await client.send("POST", "/note", { json: { note: "kept" }, headers: { "X-CSRF-Token": tokenAsGuest } });

        expect(CsrfTokenMask.reveal(client.csrfToken as string)).not.toBe(CsrfTokenMask.reveal(tokenAsGuest));
        expect(refused.response.status).toBe(403);
        expect(await refused.response.json()).toMatchObject({ code: "csrf_token_mismatch" });
    });

    test("dispatches UserSignedInEvent with the password method and the stored session's id, once the session is saved", async () =>
    {
        const wiring = await wiringWithUsers();

        await wiring.client().signIn("/sign-in", "ada@example.test", PASSWORD);

        const signedInEvent = wiring.events.onlyEventOf(UserSignedInEvent);
        const storedSession = wiring.sessionStore.storedRecords().find((record) => record.userId === ADA_ID);

        expect([signedInEvent.userId, signedInEvent.method]).toEqual([ADA_ID, SignInMethod.Password]);
        expect(signedInEvent.sessionId).toBe(storedSession?.id ?? "no stored session");
    });

    test("the page the guest asked for answers once they have signed in", async () =>
    {
        const wiring = await wiringWithUsers();
        const client = wiring.client();

        const asGuest = await client.send("GET", "/dashboard?tab=2");

        await client.signIn("/sign-in?next=%2Fdashboard%3Ftab%3D2", "ada@example.test", PASSWORD);

        const afterSigningIn = await client.send("GET", "/dashboard?tab=2");

        expect(asGuest.response.status).toBe(401);
        expect(afterSigningIn.response.status).toBe(200);
        expect(await afterSigningIn.response.json()).toEqual({ tab: "2" });
    });
});

describe("context.auth.authenticate() — the stamp a session is established under", () =>
{
    test("is the stamp read with the password: replaced between the check and the session being made, the sign-in answers and its session stops at the next request", async () =>
    {
        // The read of the credentials answers the stamp as it was when the
        // password was checked; the user's row then holds a new one, as a
        // password reset made at that moment leaves it.
        const wiring = await wiringWithUsers();
        const client = wiring.client();

        AuthStatementAnswers.nextUserReadWithStamp(wiring.database, REPLACED_STAMP);

        const signedIn = await client.signIn("/sign-in", "ada@example.test", PASSWORD);

        expect(signedIn.response.status).toBe(200);

        // Every later read of the user's row holds the stamp the reset left.
        AuthStatementAnswers.nextUserReadWithStamp(wiring.database, REPLACED_STAMP);

        expect(await userSeenBy(client)).toBeNull();
    });

    test("a session made by a sign-in stops at its next request once the user's stamp is replaced: it is a guest's, its row is deleted and its cookie expired", async () =>
    {
        const wiring = await wiringWithUsers();
        const client = wiring.client();

        await client.signIn("/sign-in", "ada@example.test", PASSWORD);

        // The user is signed out everywhere: the loader's read of their row
        // answers a stamp the session was not made under.
        AuthStatementAnswers.nextUserReadWithStamp(wiring.database, REPLACED_STAMP);

        const nextRequest = await client.send("GET", "/whoami");

        expect(await nextRequest.response.json()).toMatchObject({ user: null });
        expect(wiring.sessionStore.storedRecords().filter((record) => record.userId === ADA_ID)).toEqual([]);
        expect(nextRequest.sessionSetCookie).toMatch(/Max-Age=0/u);
    });

    test("a user deleted between the password check and the read of their row is a failed sign-in, not a session for nobody", async () =>
    {
        const wiring = await wiringWithUsers();

        wiring.database.answerNoRowsToNextStatementContaining('where "users"."id" = $1');

        const refused = await wiring.client().signIn("/sign-in", "ada@example.test", PASSWORD);
        const failedEvent = wiring.events.onlyEventOf(SignInFailedEvent);

        expect(refused.response.status).toBe(422);
        expect([failedEvent.reason, failedEvent.userId]).toEqual([SignInFailureReason.UnknownAddress, null]);
        expect(wiring.events.eventsOf(UserSignedInEvent)).toEqual([]);
    });
});

describe("context.auth.authenticate() — a sign-in that fails", () =>
{
    test.each(FAILED_SIGN_INS)("$label: answered 422, after exactly one hash verification", async ({ credentials }) =>
    {
        const wiring = await wiringWithUsers();
        const client = wiring.client();

        await client.fetchCsrfToken();
        wiring.hashes.resetCounts();

        const refused = await client.send("POST", "/sign-in", { json: credentials });

        expect(refused.response.status).toBe(422);
        expect(wiring.hashes.verificationCount).toBe(1);
    });

    test("a stored hash that cannot be read: the one verification checks the posted password against the decoy, the hash an address nobody has is checked against, and never against the stored text, which would be answered at once", async () =>
    {
        const wiring = await wiringWithUsers();
        const client = wiring.client();

        await client.send("POST", "/sign-in", { json: { email: "nobody@example.test", password: PASSWORD } });

        const decoyHash = wiring.hashes.verifications[0]?.storedHash ?? "no verification was run";

        wiring.hashes.resetCounts();
        await client.send("POST", "/sign-in", { json: { email: "broken@example.test", password: PASSWORD } });

        // A hash the manager can read is one verify() does the hashing work for.
        expect(wiring.hashes.inspect(decoyHash).ok).toBe(true);
        expect(wiring.hashes.verifications).toEqual([{ plaintext: PASSWORD, storedHash: decoyHash }]);
    });

    test.each([
        { label: "a password that is not text", password: 12345 },
        { label: "no password at all", password: undefined },
        { label: "the password with a lone surrogate after it", password: `${PASSWORD}\uD800` },
        { label: "a lone low surrogate", password: "\uDC00" },
    ])("$label: the one verification checks the empty text against the user's own hash, a check that does the hashing work a wrong password does", async ({ password }) =>
    {
        const wiring = await wiringWithUsers();
        const ownHash = await wiring.hashes.make(PASSWORD);

        wiring.database.hold(TestUsersTable.TABLE_NAME, [TestUsersTable.heldRow({ id: 7, email: "own-hash@example.test", passwordHash: ownHash })]);
        wiring.hashes.resetCounts();

        const refused = await wiring.client().send("POST", "/sign-in", { json: { email: "own-hash@example.test", password: password } });

        expect(refused.response.status).toBe(422);
        expect(wiring.hashes.verifications).toEqual([{ plaintext: "", storedHash: ownHash }]);
    });

    test.each(FAILED_SIGN_INS)("$label: SignInFailedEvent says why and for whom, and the guest's session is left with no user", async ({ credentials, reason, userId, emailAddress }) =>
    {
        const wiring = await wiringWithUsers();
        const client = wiring.client();

        await client.send("POST", "/sign-in", { json: credentials });

        const failedEvent = wiring.events.onlyEventOf(SignInFailedEvent);

        expect([failedEvent.reason, failedEvent.userId, failedEvent.emailAddress]).toEqual([reason, userId, emailAddress]);
        expect(wiring.events.eventsOf(UserSignedInEvent)).toEqual([]);
        expect(wiring.sessionStore.storedRecords().map((record) => record.userId)).toEqual([null]);
        expect(await userSeenBy(client)).toBeNull();
    });

    test("every failed sign-in is answered word for word the same, whatever made it fail", async () =>
    {
        const wiring = await wiringWithUsers();
        const answers = new Set<string>();

        for (const failedSignIn of FAILED_SIGN_INS)
        {
            const refused = await wiring.client().send("POST", "/sign-in", { json: failedSignIn.credentials });

            answers.add(JSON.stringify(await answerWithoutRequestId(refused)));
        }

        expect([...answers]).toHaveLength(1);
    });

    test("the answer names the email field with the one message, and says nothing of which part was wrong", async () =>
    {
        const wiring = await wiringWithUsers();

        const refused = await wiring.client().send("POST", "/sign-in", { json: { email: "nobody@example.test", password: PASSWORD } });

        expect(await answerWithoutRequestId(refused)).toEqual({
            code: "validation_failed",
            message: `422 ${InvalidCredentialsException.MESSAGE}`,
            errors: { email: [InvalidCredentialsException.MESSAGE] },
        });
    });

    test("no record logged for a failed sign-in holds the address tried or the password", async () =>
    {
        const wiring = await wiringWithUsers();

        // The record of a failed sign-in is a debug one, so every level is kept.
        getGlobalLogger().setLevel(LogLevel.DEBUG);

        await wiring.client().send("POST", "/sign-in", { json: { email: "nobody@example.test", password: PASSWORD } });
        await wiring.client().send("POST", "/sign-in", { json: { email: "ada@example.test", password: WRONG_PASSWORD } });
        await log().flush();

        const everythingLogged = JSON.stringify(wiring.log.records().map((record) => [record.message, record.context, record.extra]));

        expect(wiring.log.records().some((record) => record.channel === "Auth" && record.message.includes("A sign-in with an address and a password failed"))).toBe(true);
        expect(everythingLogged).not.toContain("nobody@example.test");
        expect(everythingLogged).not.toContain("ada@example.test");
        expect(everythingLogged).not.toContain(PASSWORD);
        expect(everythingLogged).not.toContain(WRONG_PASSWORD);
    });

    test("a retired user cannot sign in: the read of the credentials asks for a live row only, and with none found the address reads as unknown, after one verification", async () =>
    {
        const wiring = await wiringWithUsers({ usersTable: TestUsersTable.withSoftDeletes });

        wiring.database.hold(TestUsersTable.TABLE_NAME, [
            TestUsersTable.heldRow({ id: 9, email: "retired@example.test", passwordHash: await wiring.hashes.make(PASSWORD), deletedAt: Instant.fromIso("2026-11-01T00:00:00.000Z") }),
        ]);
        wiring.hashes.resetCounts();
        // The fake answers by the first comparison only; Postgres applies
        // the soft-delete condition the statement carries, and finds no row.
        wiring.database.answerNoRowsToNextStatementContaining('"users"."email" = $1');

        const refused = await wiring.client().send("POST", "/sign-in", { json: { email: "retired@example.test", password: PASSWORD } });
        const credentialsRead = wiring.database.statements().find((statement) => statement.text.includes('"users"."email" = $1'));
        const failedEvent = wiring.events.onlyEventOf(SignInFailedEvent);

        expect(credentialsRead?.text).toContain('"users"."deleted_at" is null');
        expect(refused.response.status).toBe(422);
        expect(wiring.hashes.verificationCount).toBe(1);
        expect([failedEvent.reason, failedEvent.userId]).toEqual([SignInFailureReason.UnknownAddress, null]);
    });
});

describe("a sign-in posted by a page on another site", () =>
{
    test("marked cross-site by the browser, it is refused for where it came from, though it carries the visitor's own token, and signs the visitor in to nobody's account", async () =>
    {
        // The other site's page posts its owner's address and password,
        // with the visitor's cookie, to sign the visitor in to that account.
        const wiring = await wiringWithUsers();
        const visitor = wiring.client();

        await visitor.fetchCsrfToken();

        const posted = await visitor.send("POST", "/sign-in", {
            json: { email: "ada@example.test", password: PASSWORD },
            headers: { "Sec-Fetch-Site": "cross-site", "X-CSRF-Token": visitor.csrfToken ?? "no token was fetched" },
        });

        expect(posted.response.status).toBe(403);
        expect(await posted.response.json()).toMatchObject({ code: "csrf_cross_site_request" });
        expect(wiring.hashes.verificationCount).toBe(0);
        expect(wiring.events.eventsOf(UserSignedInEvent)).toEqual([]);
        expect(wiring.storedSessionCountOf(ADA_ID)).toBe(0);
        expect(await userSeenBy(visitor)).toBeNull();
    });
});

describe("context.auth.tryAuthenticate()", () =>
{
    test("answers a failed sign-in as a Result holding InvalidCredentialsException, in place of throwing, and signs nobody in", async () =>
    {
        const wiring = await wiringWithUsers();

        const tried = await wiring.client().send("POST", "/try-sign-in", { json: { email: "ada@example.test", password: WRONG_PASSWORD } });

        expect(tried.response.status).toBe(200);
        expect(await tried.response.json()).toEqual({ ok: false, isInvalidCredentials: true, user: null, signInMethod: null });
        expect(wiring.events.onlyEventOf(SignInFailedEvent).reason).toBe(SignInFailureReason.WrongPassword);
    });

    test("signs the user in on a match, and the request reads the password as how its user was signed in", async () =>
    {
        const wiring = await wiringWithUsers();

        const tried = await wiring.client().send("POST", "/try-sign-in", { json: { email: "ada@example.test", password: PASSWORD } });

        expect(await tried.response.json()).toEqual({ ok: true, isInvalidCredentials: false, user: ADA_ID, signInMethod: SignInMethod.Password });
    });
});

describe("the decoy hash a failed sign-in is checked against", () =>
{
    test("is made once, by the first sign-in of the boot whichever way it goes, and never again", async () =>
    {
        const wiring = await wiringWithUsers();
        const client = wiring.client();

        await client.signIn("/sign-in", "ada@example.test", PASSWORD);

        const hashesMadeByTheFirstSignIn = wiring.hashes.hashCount;

        await client.send("POST", "/sign-in", { json: { email: "nobody@example.test", password: PASSWORD } });
        await client.send("POST", "/sign-in", { json: { email: "nopass@example.test", password: PASSWORD } });

        expect(hashesMadeByTheFirstSignIn).toBe(1);
        expect(wiring.hashes.hashCount).toBe(1);
    });

    test("two sign-ins at once share the one decoy being made", async () =>
    {
        const wiring = await wiringWithUsers();
        const firstClient = wiring.client();
        const secondClient = wiring.client();

        await firstClient.fetchCsrfToken();
        await secondClient.fetchCsrfToken();

        const settled = await Promise.allSettled([
            firstClient.send("POST", "/sign-in", { json: { email: "nobody@example.test", password: PASSWORD } }),
            secondClient.send("POST", "/sign-in", { json: { email: "nobody-else@example.test", password: PASSWORD } }),
        ]);

        expect(settled.map((outcome) => outcome.status === "fulfilled" ? outcome.value.response.status : outcome.reason)).toEqual([422, 422]);
        expect(wiring.hashes.hashCount).toBe(1);
    });
});

describe("a hash made with outdated settings", () =>
{
    test("is replaced at a sign-in, by an UPDATE guarded by the hash that was verified, so a password set a moment before is never overwritten", async () =>
    {
        const wiring = await wiringWithUsers();
        const outdatedHash = await hashUnderOlderSettings(PASSWORD);

        wiring.database.hold(TestUsersTable.TABLE_NAME, [TestUsersTable.heldRow({ id: 7, email: "outdated@example.test", passwordHash: outdatedHash })]);

        const signedIn = await wiring.client().signIn("/sign-in", "outdated@example.test", PASSWORD);
        const rehash = wiring.database.statements().filter((statement) => statement.text.startsWith('update "users" set "password_hash"'));
        const [newHash, , userId, guardHash] = rehash[0]?.parameters ?? [];

        expect(signedIn.response.status).toBe(200);
        expect(rehash).toHaveLength(1);
        expect(rehash[0]?.text).toContain('where "users"."id" = $3 and "users"."password_hash" = $4');
        expect([userId, guardHash]).toEqual([7, outdatedHash]);
        expect(wiring.hashes.needsRehash(String(newHash))).toBe(false);
        expect(await wiring.hashes.verify(PASSWORD, String(newHash))).toBe(true);
    });

    test("a hash made with the current settings is left as it is: a sign-in writes nothing to the users table", async () =>
    {
        const wiring = await wiringWithUsers();

        await wiring.client().signIn("/sign-in", "ada@example.test", PASSWORD);

        expect(wiring.database.writeStatements()).toEqual([]);
    });

    test("a wrong password checked against an outdated hash replaces nothing", async () =>
    {
        const wiring = await wiringWithUsers();

        wiring.database.hold(TestUsersTable.TABLE_NAME, [TestUsersTable.heldRow({ id: 7, email: "outdated@example.test", passwordHash: await hashUnderOlderSettings(PASSWORD) })]);

        await wiring.client().send("POST", "/sign-in", { json: { email: "outdated@example.test", password: WRONG_PASSWORD } });

        expect(wiring.database.writeStatements()).toEqual([]);
    });
});

describe("context.auth.intendedPath() — where a guest is sent on to once signed in", () =>
{
    test("answers the page the guest asked for, carried in the sign-in's query as next", async () =>
    {
        const wiring = await wiringWithUsers();

        const signedIn = await wiring.client().signIn(`/sign-in?next=${encodeURIComponent("/dashboard?tab=2")}`, "ada@example.test", PASSWORD);

        expect(await signedIn.response.json()).toMatchObject({ next: "/dashboard?tab=2" });
    });

    test.each([
        { label: "a protocol-relative address", next: "//evil.example/x" },
        { label: "a full URL", next: "https://evil.example/x" },
        { label: "a javascript: address", next: "javascript:alert(1)" },
        { label: "a backslash after the slash", next: "/\\evil.example" },
        { label: "a tab between two slashes", next: "/\t/evil.example" },
        { label: "a line break", next: "/ok\r\nSet-Cookie: x=1" },
        { label: "a DEL character", next: "/ok\x7F" },
        { label: "no leading slash", next: "dashboard" },
        { label: "an empty value", next: "" },
        { label: "a path of 2,049 bytes", next: `/${"a".repeat(2048)}` },
    ])("$label in the query is not followed, and the fallback is answered", async ({ next }) =>
    {
        const wiring = await wiringWithUsers();

        const signedIn = await wiring.client().signIn(`/sign-in?next=${encodeURIComponent(next)}`, "ada@example.test", PASSWORD);

        expect(await signedIn.response.json()).toMatchObject({ next: "/home" });
    });

    test.each([
        { label: "a path of exactly 2,048 bytes", next: `/${"a".repeat(2047)}` },
        { label: "a path holding a non-ASCII letter", next: `/caf${E_ACUTE}` },
        { label: "a path with a query and a fragment", next: "/dashboard?tab=2#billing" },
    ])("$label is a path inside the app, and is followed", async ({ next }) =>
    {
        const wiring = await wiringWithUsers();

        const signedIn = await wiring.client().signIn(`/sign-in?next=${encodeURIComponent(next)}`, "ada@example.test", PASSWORD);

        expect(await signedIn.response.json()).toMatchObject({ next: next });
    });

    test("is read from the form's body when the query has none", async () =>
    {
        const wiring = await wiringWithUsers();

        const signedIn = await wiring.client().send("POST", "/sign-in", { json: { email: "ada@example.test", password: PASSWORD, next: "/dashboard" } });

        expect(await signedIn.response.json()).toMatchObject({ next: "/dashboard" });
    });

    test("the query's next is read before the body's", async () =>
    {
        const wiring = await wiringWithUsers();

        const signedIn = await wiring.client().send("POST", "/sign-in?next=%2Ffrom-the-query", { json: { email: "ada@example.test", password: PASSWORD, next: "/from-the-body" } });

        expect(await signedIn.response.json()).toMatchObject({ next: "/from-the-query" });
    });

    test.each([
        { label: "a protocol-relative address", next: "//evil.example" },
        { label: "a number", next: 42 },
        { label: "a list of paths", next: ["/dashboard"] },
        { label: "an object", next: { path: "/dashboard" } },
        { label: "a lone surrogate", next: "/caf\uD800" },
    ])("$label as the body's next is not followed, and the fallback is answered", async ({ next }) =>
    {
        const wiring = await wiringWithUsers();

        const signedIn = await wiring.client().send("POST", "/sign-in", { json: { email: "ada@example.test", password: PASSWORD, next: next } });

        expect(await signedIn.response.json()).toMatchObject({ next: "/home" });
    });
});

describe("signing in over another user's session", () =>
{
    test("ends the first user's stored session, and starts the second user's from an empty one", async () =>
    {
        const wiring = await wiringWithUsers();
        const client = wiring.client();

        await client.signIn("/sign-in", "ada@example.test", PASSWORD);
        await client.send("POST", "/note", { json: { note: "Ada's own note" } });

        const signedInAgain = await client.signIn("/sign-in", "grace@example.test", PASSWORD);

        expect(signedInAgain.response.status).toBe(200);
        expect(wiring.sessionStore.storedRecords().map((record) => record.userId)).toEqual([GRACE_ID]);
        expect(await (await client.send("GET", "/whoami")).response.json()).toEqual({ user: "grace@example.test", note: null });
    });

    test("reports UserSignedOutEvent for the first user, then UserSignedInEvent for the second", async () =>
    {
        const wiring = await wiringWithUsers();
        const client = wiring.client();

        await client.signIn("/sign-in", "ada@example.test", PASSWORD);

        const heardBefore = wiring.events.recorder.events().length;

        await client.signIn("/sign-in", "grace@example.test", PASSWORD);

        const signInEvents = wiring.events.recorder.events().slice(heardBefore).flatMap((event) =>
        {
            if (event instanceof UserSignedOutEvent)
            {
                return [["signed-out", event.userId]];
            }

            return event instanceof UserSignedInEvent ? [["signed-in", event.userId]] : [];
        });

        expect(signInEvents).toEqual([["signed-out", ADA_ID], ["signed-in", GRACE_ID]]);
    });
});

describe("the Unicode forms of one password", () =>
{
    test.each([
        { label: "set with a composed e-acute, typed with a decomposed one", setAs: `caf${E_ACUTE}-secret-22`, typedAs: `caf${E_THEN_COMBINING_ACUTE}-secret-22` },
        { label: "set with a full-width letter, typed with the plain letter", setAs: `${FULL_WIDTH_A}bc-secret-33`, typedAs: "Abc-secret-33" },
    ])("$label: signs the user in, since both forms are one password", async ({ setAs, typedAs }) =>
    {
        const wiring = await wiringWithUsers();

        wiring.database.hold(TestUsersTable.TABLE_NAME, [TestUsersTable.heldRow({ id: 8, email: "unicode@example.test", passwordHash: await wiring.hashes.make(setAs) })]);

        const signedIn = await wiring.client().signIn("/sign-in", "unicode@example.test", typedAs);

        expect(signedIn.response.status).toBe(200);
    });

    test.each([
        { label: "the decomposed e-acute, against a hash of the composed one", setAs: `caf${E_ACUTE}-secret-22`, otherForm: `caf${E_THEN_COMBINING_ACUTE}-secret-22` },
        { label: "the full-width letter, against a hash of it", setAs: `${FULL_WIDTH_A}bc-secret-33`, otherForm: `${FULL_WIDTH_A}bc-secret-33` },
    ])("$label: Hash.verify() accepts it, and refuses it with { normalise: false }, since the stored hash is of the normalised form", async ({ setAs, otherForm }) =>
    {
        await AuthTestWiring.create();

        const storedHash = await Hash.make(setAs);

        expect(await Hash.verify(otherForm, storedHash)).toBe(true);
        expect(await Hash.verify(otherForm, storedHash, { normalise: false })).toBe(false);
    });

    test("the plain letter, exactly as typed, matches the hash of a password set with the full-width one, since the hash is of the normalised form", async () =>
    {
        await AuthTestWiring.create();

        const storedHash = await Hash.make(`${FULL_WIDTH_A}bc-secret-33`);

        expect(await Hash.verify("Abc-secret-33", storedHash, { normalise: false })).toBe(true);
    });
});

describe("context.auth.establishSession()", () =>
{
    test("signs in a user the app already holds, as a direct sign-in, and a guest's session keeps its values", async () =>
    {
        const wiring = await wiringWithUsers();
        const client = wiring.client();

        wiring.webRoute("POST", "/establish", establishRecordingFailuresIn([]));

        await client.send("POST", "/note", { json: { note: "kept from before" } });

        const established = await client.send("POST", "/establish", { json: { id: GRACE_ID } });

        expect(await established.response.json()).toEqual({ id: GRACE_ID, sessionUserId: GRACE_ID });
        expect(wiring.events.onlyEventOf(UserSignedInEvent).method).toBe(SignInMethod.Direct);
        expect(await (await client.send("GET", "/whoami")).response.json()).toEqual({ user: "grace@example.test", note: "kept from before" });
    });

    test("an id written as text finds the user, and the session is kept under the id the table holds", async () =>
    {
        const wiring = await wiringWithUsers();
        const client = wiring.client();

        wiring.webRoute("POST", "/establish", establishRecordingFailuresIn([]));

        const established = await client.send("POST", "/establish", { json: { id: String(GRACE_ID) } });

        expect(await established.response.json()).toEqual({ id: GRACE_ID, sessionUserId: GRACE_ID });
        expect(wiring.sessionStore.storedRecords().map((record) => record.userId)).toEqual([GRACE_ID]);
        expect(wiring.events.onlyEventOf(UserSignedInEvent).userId).toBe(GRACE_ID);
    });

    test.each([
        { label: "an id no user has", id: 999, sendsARead: true },
        { label: "the largest id a bigint key holds, which no user has", id: "9223372036854775807", sendsARead: true },
        { label: "an id one past the largest a bigint key holds", id: "9223372036854775808", sendsARead: false },
        { label: "text that is no id", id: "not-an-id", sendsARead: false },
        { label: "a fraction", id: 1.5, sendsARead: false },
        { label: "null", id: null, sendsARead: false },
        { label: "a boolean", id: true, sendsARead: false },
        { label: "an object", id: { id: 2 }, sendsARead: false },
    ])("$label: refused with UserNotFoundError, and nobody is signed in", async ({ id, sendsARead }) =>
    {
        const wiring = await wiringWithUsers();
        const failures: unknown[] = [];
        const client = wiring.client();

        wiring.webRoute("POST", "/establish", establishRecordingFailuresIn(failures));

        await client.send("POST", "/establish", { json: { id: id } });

        const readsOfTheUser = wiring.database.statementsContaining('where "users"."id" = $1');

        expect(failures).toHaveLength(1);
        expect(failures[0]).toBeInstanceOf(UserNotFoundError);
        expect(readsOfTheUser.length > 0).toBe(sendsARead);
        expect(wiring.events.eventsOf(UserSignedInEvent)).toEqual([]);
        expect(await userSeenBy(client)).toBeNull();
    });

    test("a user given with no id at all is refused with UserNotFoundError, before any read", async () =>
    {
        const wiring = await wiringWithUsers();
        const failures: unknown[] = [];

        wiring.webRoute("POST", "/establish", establishRecordingFailuresIn(failures));

        await wiring.client().send("POST", "/establish", { json: { email: "grace@example.test" } });

        expect(failures[0]).toBeInstanceOf(UserNotFoundError);
        expect(wiring.database.statements()).toEqual([]);
    });

    test.each([
        { label: "text that is no uuid", id: "not-a-uuid" },
        { label: "a uuid one character short", id: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4" },
        { label: "a uuid holding a letter outside hex", id: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4z" },
        { label: "a number", id: 42 },
    ])("on a users table with a uuid key, $label is refused with UserNotFoundError before any read", async ({ id }) =>
    {
        const wiring = await wiringWithUsers({ sessions: { session: { userIdType: SessionUserIdType.Uuid } } });
        const failures: unknown[] = [];

        wiring.webRoute("POST", "/establish", establishRecordingFailuresIn(failures));

        await wiring.client().send("POST", "/establish", { json: { id: id } });

        expect(failures[0]).toBeInstanceOf(UserNotFoundError);
        expect(wiring.database.statements()).toEqual([]);
    });
});

describe("the cost of a failed sign-in", () =>
{
    slowTest("an address nobody has, a wrong password, an account with no password and a retired account each cost about the same", async () =>
    {
        const wiring = await wiringWithUsers({ usersTable: TestUsersTable.withSoftDeletes });
        const client = wiring.client();

        wiring.database.hold(TestUsersTable.TABLE_NAME, [
            TestUsersTable.heldRow({ id: 9, email: "retired@example.test", passwordHash: await wiring.hashes.make(PASSWORD), deletedAt: Instant.fromIso("2026-11-01T00:00:00.000Z") }),
        ]);
        await client.fetchCsrfToken();
        // The first sign-in of the boot makes the decoy, so it is left out.
        await client.send("POST", "/sign-in", { json: { email: "warm-up@example.test", password: PASSWORD } });

        const kinds = [
            { label: "an address nobody has", email: "nobody@example.test", isRetired: false },
            { label: "a wrong password", email: "ada@example.test", isRetired: false },
            { label: "an account with no password", email: "nopass@example.test", isRetired: false },
            { label: "a retired account", email: "retired@example.test", isRetired: true },
        ];
        const medianMsByKind = new Map<string, number>();

        for (const kind of kinds)
        {
            const timingsMs: number[] = [];

            for (let attempt = 0; attempt < 7; attempt++)
            {
                if (kind.isRetired)
                {
                    wiring.database.answerNoRowsToNextStatementContaining('"users"."email" = $1');
                }

                const startedAt = performance.now();
                const refused = await client.send("POST", "/sign-in", { json: { email: kind.email, password: WRONG_PASSWORD } });

                timingsMs.push(performance.now() - startedAt);
                expect(refused.response.status).toBe(422);
            }

            medianMsByKind.set(kind.label, timingsMs.toSorted((first, second) => first - second)[3] as number);
        }

        const medians = [...medianMsByKind.values()];

        expect(Math.max(...medians) / Math.min(...medians), JSON.stringify(Object.fromEntries(medianMsByKind))).toBeLessThan(1.5);
    }, 30_000);
});
