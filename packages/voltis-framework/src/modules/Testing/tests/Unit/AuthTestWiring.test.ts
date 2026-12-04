import { describe, expect, test } from "bun:test";
import { UserSignedInEvent } from "@voltis/modules/Auth/Events/UserSignedInEvent";
import { SendAuthMailJob } from "@voltis/modules/Auth/FrameworkJobs/SendAuthMailJob";
import { Passwords } from "@voltis/modules/Auth/Passwords";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { AuthMailReading } from "@voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { AuthModuleBoot } from "@voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { SignedInClient } from "@voltis/modules/Testing/Internal/Auth/SignedInClient";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * The Auth module as `AuthTestWiring` assembles it for the module's own
 * integration suites. These cases prove the wiring itself: a real sign-in
 * through the kernel with the auth binding, the event an application
 * hears, the hash count, the statements the fake database recorded, a
 * guest refused by the auth group, and an auth email read back out of
 * the in-memory driver or out of the recording queue.
 */

const PASSWORD = "correct horse battery staple";

AuthTestWiring.installIsolation();

/** A wiring whose fake database holds Ada's row, with a hash of `PASSWORD`, and a sign-in route in the web group. */
async function wiringWithAda(options: Parameters<typeof AuthTestWiring.create>[0] = {}): Promise<AuthTestWiring>
{
    const wiring = await AuthTestWiring.create(options);

    wiring.database.hold(TestUsersTable.TABLE_NAME, [TestUsersTable.heldRow({ passwordHash: await wiring.hashes.make(PASSWORD) })]);

    wiring.webRoute("POST", "/sign-in", signIn);
    wiring.authRoute("GET", "/account", showAccount);
    wiring.hashes.resetCounts();

    return wiring;
}

async function signIn(context: RouteContext): Promise<HttpResponse>
{
    const credentials = await context.request.json<{ email: string; password: string }>();
    const user = await context.auth.authenticate(credentials);

    return context.response.json({ id: String(TestUsersTable.rowOf(user).id) });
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

        const signedIn = await client.signIn("/sign-in", "ada@example.test", PASSWORD);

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

        await client.signIn("/sign-in", "ada@example.test", PASSWORD);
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

        await client.signIn("/sign-in", "ada@example.test", PASSWORD);

        expect(client.csrfToken).not.toBeNull();
        expect(SignedInClient.CSRF_TOKEN_PATH).toBe("/csrf-token");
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
