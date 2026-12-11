import { describe, expect, test } from "bun:test";
import { UserSignedOutEvent } from "#voltis/modules/Auth/Events/UserSignedOutEvent";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { RouteContext, RouteHandler } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { SessionSchema } from "#voltis/modules/Session/SessionSchema";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { SessionKernelHarness } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";

/**
 * Signing a user out with `context.auth.invalidateSession()`, through the
 * real kernel. A sign-out that leaves the session alive would keep a
 * shared computer signed in, so this file pins that the rest of the
 * request is a guest's, that the session's stored row is deleted by the
 * row itself, even when another request of the same session replaced its
 * ID meanwhile, that the cookie is expired, and that one sign-out is
 * reported, once, for the user it ended.
 */

const PASSWORD = "correct horse battery staple";

const ADA_ID = 1;

/** An app value the session holds, to see that a sign-out removes it. */
const SignOutCasesSession = SessionSchema.define("sign_out_cases", { note: SessionSchema.value<string>() });

async function keepNote(context: RouteContext): Promise<HttpResponse>
{
    context.session.put(SignOutCasesSession.note, (await context.request.json<{ note: string }>()).note);

    return context.response.noContent();
}

/** Signs out, and answers what the rest of the request reads of who is signed in. */
async function signOut(context: RouteContext): Promise<HttpResponse>
{
    await context.auth.invalidateSession();

    return context.response.json({
        user: context.user,
        id: context.auth.id,
        isAuthenticated: context.auth.isAuthenticated,
        note: context.session.get(SignOutCasesSession.note) ?? null,
    });
}

async function signOutTwice(context: RouteContext): Promise<HttpResponse>
{
    await context.auth.invalidateSession();
    await context.auth.invalidateSession();

    return context.response.json({ user: context.user });
}

function rotateSessionId(context: RouteContext): HttpResponse
{
    context.session.regenerate();

    return context.response.noContent();
}

function whoAmI(context: RouteContext): HttpResponse
{
    return context.response.json({ user: context.user === null ? null : TestUsersTable.rowOf(context.user).email });
}

/**
 * A sign-out route that tells `reached` it has started, then waits for
 * `released` before it signs out: the window another request of the same
 * session runs in.
 */
function signOutOnceReleased(reached: PromiseWithResolvers<void>, released: Promise<void>): RouteHandler
{
    return async function signOutWhenReleased(context: RouteContext): Promise<HttpResponse>
    {
        reached.resolve();
        await released;
        await context.auth.invalidateSession();

        return context.response.noContent();
    };
}

/** A wiring whose users table holds Ada, with the sign-in and sign-out routes in the web group. */
async function wiringWithAda(): Promise<AuthTestWiring>
{
    const wiring = await AuthTestWiring.create();

    wiring.database.hold(TestUsersTable.TABLE_NAME, [TestUsersTable.heldRow({ id: ADA_ID, passwordHash: await wiring.hashes.make(PASSWORD) })]);
    wiring.signInRoute();
    wiring.webRoute("POST", "/sign-out", signOut);
    wiring.webRoute("POST", "/sign-out-twice", signOutTwice);
    wiring.webRoute("POST", "/note", keepNote);
    wiring.webRoute("POST", "/rotate", rotateSessionId);
    wiring.webRoute("GET", "/whoami", whoAmI);
    wiring.authRoute("GET", "/account", whoAmI);

    return wiring;
}

AuthTestWiring.installIsolation();

describe("context.auth.invalidateSession()", () =>
{
    test("the rest of the request reads a guest: no user, no id, not authenticated, and none of the session's values", async () =>
    {
        const wiring = await wiringWithAda();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        await client.send("POST", "/note", { json: { note: "Ada's own note" } });

        const signedOut = await client.send("POST", "/sign-out");

        expect(signedOut.response.status).toBe(200);
        expect(await signedOut.response.json()).toEqual({ user: null, id: null, isAuthenticated: false, note: null });
    });

    test("the answer expires the session cookie", async () =>
    {
        const wiring = await wiringWithAda();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        const signedOut = await client.send("POST", "/sign-out");

        expect(signedOut.sessionSetCookie).toMatch(/Max-Age=0/u);
    });

    test("deletes the session's stored row, so the cookie the visitor held is a guest's afterwards", async () =>
    {
        const wiring = await wiringWithAda();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);
        const cookieWhileSignedIn = client.cookie;

        await client.send("POST", "/sign-out");

        const withTheOldCookie = await wiring.harness.send("/account", { cookieHeader: cookieWhileSignedIn, headers: { Accept: "application/json" } });

        expect(cookieWhileSignedIn).not.toBeNull();
        expect(wiring.sessionStore.storedRecords()).toEqual([]);
        expect(withTheOldCookie.response.status).toBe(401);
    });

    test("dispatches UserSignedOutEvent for the user, naming the stored session they were signed out of", async () =>
    {
        const wiring = await wiringWithAda();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);
        const storedSessionId = wiring.sessionStore.storedRecords()[0]?.id;

        await client.send("POST", "/sign-out");

        const signedOutEvent = wiring.events.onlyEventOf(UserSignedOutEvent);

        expect([signedOutEvent.userId, signedOutEvent.sessionId]).toEqual([ADA_ID, storedSessionId ?? "no stored session"]);
    });

    test("deletes the row by the session's own id, so a sign-out still ends a session whose ID another request replaced meanwhile", async () =>
    {
        const wiring = await wiringWithAda();
        const reached = Promise.withResolvers<void>();
        const released = Promise.withResolvers<void>();

        wiring.webRoute("POST", "/slow-sign-out", signOutOnceReleased(reached, released.promise));

        const client = await wiring.signedInClient("ada@example.test", PASSWORD);
        const cookieWhileSignedIn = client.cookie;
        const slowSignOut = client.send("POST", "/slow-sign-out");

        await reached.promise;

        // Another tab of the same browser replaces the session's ID while
        // the sign-out waits.
        const rotated = await wiring.harness.send("/rotate", {
            method: "POST",
            cookieHeader: cookieWhileSignedIn,
            headers: { "Accept": "application/json", "Sec-Fetch-Site": "same-origin", "X-CSRF-Token": client.csrfToken ?? "" },
        });

        released.resolve();

        const [settledSignOut] = await Promise.allSettled([slowSignOut]);
        const withTheReplacedCookie = await wiring.harness.send("/account", { cookieHeader: SessionKernelHarness.cookieHeaderOf(rotated), headers: { Accept: "application/json" } });

        expect(rotated.response.status).toBe(204);
        expect(settledSignOut.status === "fulfilled" ? settledSignOut.value.response.status : settledSignOut.reason).toBe(204);
        expect(wiring.sessionStore.storedRecords()).toEqual([]);
        expect(withTheReplacedCookie.response.status).toBe(401);
    });

    test("called twice in one request, it signs out once and reports one sign-out", async () =>
    {
        const wiring = await wiringWithAda();
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        const signedOut = await client.send("POST", "/sign-out-twice");

        expect(signedOut.response.status).toBe(200);
        expect(wiring.events.eventsOf(UserSignedOutEvent)).toHaveLength(1);
        expect(wiring.sessionStore.storedRecords()).toEqual([]);
    });

    test("a guest's sign-out ends the guest's session and reports no sign-out, since nobody was signed in", async () =>
    {
        const wiring = await wiringWithAda();
        const client = wiring.client();

        await client.send("POST", "/note", { json: { note: "a guest's note" } });

        const signedOut = await client.send("POST", "/sign-out");

        expect(signedOut.response.status).toBe(200);
        expect(wiring.events.eventsOf(UserSignedOutEvent)).toEqual([]);
        expect(wiring.sessionStore.storedRecords()).toEqual([]);
    });
});
