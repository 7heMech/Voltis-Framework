import { describe, expect, test } from "bun:test";
import { UserSignedInEvent } from "#voltis/modules/Auth/Events/UserSignedInEvent";
import { SendAuthMailJob } from "#voltis/modules/Auth/FrameworkJobs/SendAuthMailJob";
import { Passwords } from "#voltis/modules/Auth/Passwords";
import { db } from "#voltis/modules/Database/Helpers/db";
import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { RouteContext } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { AuthMailReading } from "#voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { AuthModuleBoot } from "#voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { SignedInClient } from "#voltis/modules/Testing/Internal/Auth/SignedInClient";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * The Auth module as `AuthTestWiring` assembles it for the module's own
 * integration suites. These cases prove the wiring itself: a real sign-in
 * through the kernel with the auth binding, the event an application
 * hears, the hash count, the statements the fake database recorded, a
 * guest refused by the auth group, and an auth email read back out of
 * the in-memory driver or out of the recording queue. They also pin what
 * a case may change about the wiring and the helpers it reads it with.
 */

const PASSWORD = "correct horse battery staple";

AuthTestWiring.installIsolation();

/** A wiring whose fake database holds Ada's row, with a hash of `PASSWORD`, and a sign-in route in the web group. */
async function wiringWithAda(options: Parameters<typeof AuthTestWiring.create>[0] = {}): Promise<AuthTestWiring>
{
    const wiring = await AuthTestWiring.create(options);

    wiring.database.hold(TestUsersTable.TABLE_NAME, [TestUsersTable.heldRow({ passwordHash: await wiring.hashes.make(PASSWORD) })]);

    wiring.signInRoute();
    wiring.authRoute("GET", "/account", showAccount);
    wiring.hashes.resetCounts();

    return wiring;
}

/** Answers with the method the request is handled as, and the one it was sent with. */
function showMethods(context: RouteContext): HttpResponse
{
    return context.response.json({ method: context.request.method, sentMethod: context.request.sentMethod });
}

function showAccount(context: RouteContext): HttpResponse
{
    return context.response.json({ email: TestUsersTable.rowOf(context.user).email });
}

describe("AuthTestWiring — a request signed in through the real kernel", () =>
{
    test("a sign-in answers with the user, dispatches UserSignedInEvent once the session is saved, and verifies one password", async () =>
    {
        const wiring = await wiringWithAda();
        const client = wiring.client();

        const signedIn = await client.signIn(AuthTestWiring.SIGN_IN_PATH, "ada@example.test", PASSWORD);

        expect(signedIn.response.status).toBe(200);
        expect(await signedIn.response.json()).toEqual({ id: "1" });
        expect(wiring.events.onlyEventOf(UserSignedInEvent).userId).toBe(1);
        expect(wiring.hashes.verificationCount).toBe(1);
        expect(wiring.database.statements().some((statement) => statement.text.includes('from "users"'))).toBe(true);
    });

    test("the signed-in client's next request reaches a route the auth group guards, as the same user", async () =>
    {
        const wiring = await wiringWithAda();
        const client = wiring.client();

        await client.signIn(AuthTestWiring.SIGN_IN_PATH, "ada@example.test", PASSWORD);
        const account = await client.send("GET", "/account");

        expect(account.response.status).toBe(200);
        expect(await account.response.json()).toEqual({ email: "ada@example.test" });
    });

    test("a guest is refused that route with a 401, as JSON, and the route's handler never runs", async () =>
    {
        const wiring = await wiringWithAda();

        const refused = await wiring.client().send("GET", "/account");

        expect(refused.response.status).toBe(401);
        expect(refused.response.headers.get("Content-Type")).toContain("application/json");
    });

    test("the client asks the token route before its first write, so the CSRF check lets the sign-in through", async () =>
    {
        const wiring = await wiringWithAda();
        const client = wiring.client();

        expect(client.csrfToken).toBeNull();

        await client.signIn(AuthTestWiring.SIGN_IN_PATH, "ada@example.test", PASSWORD);

        expect(client.csrfToken).not.toBeNull();
        expect(SignedInClient.CSRF_TOKEN_PATH).toBe("/csrf-token");
    });
});

describe("AuthTestWiring — the helpers a case signs in and reads with", () =>
{
    test("signedInClient() hands back a client signed in through the sign-in route, and fails loud when the sign-in is refused", async () =>
    {
        const wiring = await wiringWithAda();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        expect((await client.send("GET", "/account")).response.status).toBe(200);
        expect(wiring.events.eventsOf(UserSignedInEvent)).toHaveLength(1);
        await expect(wiring.signedInClient("ada@example.test", "not the password")).rejects.toThrow("Signing ada@example.test in was answered with");
    });

    test("sessionStore is the store the sign-in saved its session in, counted per user, and it and sessionWiring fail loud in an application with no Session module", async () =>
    {
        const wiring = await wiringWithAda();

        await wiring.signedInClient("ada@example.test", PASSWORD);

        expect(wiring.sessionStore.storedRecords().map((record) => String(record.userId))).toEqual(["1"]);
        expect(wiring.sessionStore).toBe(wiring.harness.wiring.driver);
        expect(wiring.sessionWiring).toBe(wiring.harness.wiring);
        expect([wiring.storedSessionCountOf(1), wiring.storedSessionCountOf("1"), wiring.storedSessionCountOf(2)]).toEqual([1, 1, 0]);

        const withoutSessions = await AuthTestWiring.create({ sessions: null });

        expect(() => withoutSessions.sessionStore).toThrow("The wiring was built with no Session module");
        expect(() => withoutSessions.sessionWiring).toThrow("The wiring was built with no Session module");
    });

    test("mailClassesWithout() leaves out the named emails' classes and keeps every other one", () =>
    {
        const withoutTwo = AuthTestWiring.mailClassesWithout("magicLink", "emailVerification");

        expect(Object.keys(withoutTwo).sort()).toEqual(["emailChangeCode", "emailChangeNotice", "firstPassword", "passwordReset"]);
        expect(withoutTwo.passwordReset).toBe(AuthTestWiring.FIXTURE_MAIL_CLASSES.passwordReset);
        expect(Object.keys(AuthTestWiring.mailClassesWithout())).toHaveLength(6);
    });
});

describe("AuthTestWiring — what a case may change", () =>
{
    test("allowMethodSpoofing lets a POST name DELETE as the method it is handled as; without it the POST stays a POST", async () =>
    {
        const spoofing = await AuthTestWiring.create({ allowMethodSpoofing: true });
        const plain = await AuthTestWiring.create();

        spoofing.webRoute("DELETE", "/thing", showMethods);
        plain.webRoute("DELETE", "/thing", showMethods);
        plain.webRoute("POST", "/thing", showMethods);

        const spoofed = await spoofing.client().send("POST", "/thing?_method=DELETE");
        const unspoofed = await plain.client().send("POST", "/thing?_method=DELETE");

        expect(await spoofed.response.json()).toEqual({ method: "DELETE", sentMethod: "POST" });
        expect(await unspoofed.response.json()).toEqual({ method: "POST", sentMethod: "POST" });
    });

    test("givesRequestIds gives each request an id, which the answer carries as X-Request-Id; without it a request has none", async () =>
    {
        const giving = await AuthTestWiring.create({ givesRequestIds: true });
        const plain = await AuthTestWiring.create();
        const answerRequestId = (context: RouteContext): HttpResponse => context.response.json({ id: context.requestId });

        giving.webRoute("GET", "/id", answerRequestId);
        plain.webRoute("GET", "/id", answerRequestId);

        const given = await giving.client().send("GET", "/id");
        const givenId = (await given.response.json() as { readonly id: string | null }).id;

        expect(givenId).not.toBeNull();
        expect(given.response.headers.get("X-Request-Id")).toBe(givenId);
        expect(await (await plain.client().send("GET", "/id")).response.json()).toEqual({ id: null });
    });

    test("fakeDatabase reaches the fake database: with a read replica, a read outside any transaction runs on the read side", async () =>
    {
        const wiring = await AuthTestWiring.create({ fakeDatabase: { withReadReplica: true } });

        await db().from(TestUsersTable.bigint).get();

        expect(wiring.database.statementsContaining('from "users"').map((statement) => statement.side)).toEqual([ConnectionSide.Read]);
    });
});

describe("AuthTestWiring — an auth email", () =>
{
    test("sent inside the call, it reaches the in-memory driver, and its link and token read back out of it", async () =>
    {
        const wiring = await wiringWithAda();

        await Passwords.sendResetLink("ada@example.test");

        const resetMail = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, "ada@example.test");

        expect(resetMail.kind).toBe("password-reset");
        expect(resetMail.link).toStartWith(`${AuthTestWiring.APPLICATION_URL}/reset-password?token=`);
        expect(resetMail.token).toHaveLength(43);
    });

    test("queued, it reaches the recording queue as one SendAuthMailJob, and nothing is sent in the call", async () =>
    {
        const wiring = await wiringWithAda({ auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, mail: { queued: true } } });

        await Passwords.sendResetLink("ada@example.test");

        expect(wiring.jobs.pushes.map((push) => [push.route, push.jobClass])).toEqual([["application-queue", SendAuthMailJob]]);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });
});
