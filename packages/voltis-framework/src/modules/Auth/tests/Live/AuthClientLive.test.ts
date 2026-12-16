import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { EmailUnverifiedError } from "#voltis/modules/Client/Errors/EmailUnverifiedError";
import { UnauthenticatedError } from "#voltis/modules/Client/Errors/UnauthenticatedError";
import { VoltisClient } from "#voltis/modules/Client/VoltisClient";
import type { Application } from "#voltis/modules/System/Application";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthLiveApp } from "#voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { ImpersonationProbeApp } from "#voltis/modules/Testing/Internal/Auth/ImpersonationProbeApp";
import { CookieKeepingFetch } from "#voltis/modules/Testing/Internal/Client/CookieKeepingFetch";
import type { BrowserSentRequest } from "#voltis/modules/Testing/Internal/Client/CookieKeepingFetch";
import { FakeClientPage } from "#voltis/modules/Testing/Internal/Client/FakeClientPage";
import { LiveApp } from "#voltis/modules/Testing/Internal/Database/LiveApp";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";

/**
 * The browser client, `VoltisClient`, against a real kernel over a
 * socket, with Postgres behind it: what a page's scripts meet. The
 * client's own suite pins every rule of it over scripted answers; this
 * file pins that the server's real answers drive those rules as they
 * should. A guest's first write asks `csrfTokenPath` for a token and is
 * sent once; a sign-in replaces the session's token and the client
 * carries the new one into the next write with no reload; a signed-out
 * session's token is forgotten and the next write asks again; and the
 * server's own `401` and `email_unverified` refusals run the client's
 * two handlers. That writes started at once share one request for a
 * token, so the server stores one session, is pinned against the same
 * real stack by the Session module's `CsrfLive.test.ts`.
 *
 * The client runs in Bun, on a `FakeClientPage` at the app's address,
 * sending through a `CookieKeepingFetch`, which keeps the session's
 * cookie as a browser would and records every request it sends. The
 * app is the auth live fixture with the `ImpersonationProbe` module
 * (`ImpersonationProbeApp`), for its note route, a write that answers
 * who it ran as, and its operator's route that revokes a user's
 * sessions from outside the web group.
 *
 * Runs only under the open gate (`bun run test:auth:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

/** A page of the app open in a browser: the client its scripts call the app with, and the browser it sends through. */
type OpenPage = {
    readonly client: VoltisClient;
    readonly browser: CookieKeepingFetch;
    readonly handlerCalls: { unauthenticated: number; emailUnverified: number };
};

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_client" });

/** The route the fixture app makes the session's CSRF token on, which the client is given as `csrfTokenPath`. */
const CSRF_TOKEN_PATH = "/csrf-token";

/** The password every user the file signs up is given. */
const PASSWORD = "correct horse battery staple";

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.resetOwnSchemas();
});

afterAll(async () =>
{
    await harness.stop();
});

async function servedApp(applicationName: string): Promise<Application>
{
    return (await AuthLiveApp.serve(harness, ImpersonationProbeApp.options(applicationName))).application;
}

/**
 * A page of the app at `application`'s address, freshly opened: no
 * token in its meta tag, no cookie, and the client given the fixture's
 * token route. Each handler only counts its calls.
 */
function openedPage(application: Application): OpenPage
{
    const browser = new CookieKeepingFetch();
    const handlerCalls = { unauthenticated: 0, emailUnverified: 0 };
    const client = new VoltisClient({
        page: new FakeClientPage({ origin: new URL(application.serverUrl).origin }),
        fetch: browser.fetch,
        csrfTokenPath: CSRF_TOKEN_PATH,
        onUnauthenticated: () =>
        {
            handlerCalls.unauthenticated += 1;
        },
        onEmailUnverified: () =>
        {
            handlerCalls.emailUnverified += 1;
        },
    });

    return { client: client, browser: browser, handlerCalls: handlerCalls };
}

/** Signs a new user up from `page`, which the sign-up signs in, and answers their id. */
async function signUpFrom(page: OpenPage, email: string): Promise<string>
{
    const signedUp = await page.client.post<{ readonly id: string }>("/sign-up", { email: email, password: PASSWORD, firstName: "Ada" });

    if (signedUp.ok === false)
    {
        throw new Error(`Signing ${email} up was refused: ${signedUp.error.message}`);
    }

    return signedUp.data.id;
}

/** The requests the page's browser sent from the `fromIndex`th on, as method, path and status. */
function requestsSince(page: OpenPage, fromIndex: number): readonly (readonly [string, string, number])[]
{
    return page.browser.requests.slice(fromIndex).map((request: BrowserSentRequest) => [request.method, request.path, request.status] as const);
}

describe("AuthClientLive — the CSRF token, carried from the server's own answers", () =>
{
    LiveApp.installTeardown();

    liveTest("a guest's first write from a page with no token asks the token route first, then is sent once and answered with no refusal", async () =>
    {
        const page = openedPage(await servedApp("voltis-live-auth-client-first-write"));

        const signedUp = await page.client.post("/sign-up", { email: "ada@example.test", password: PASSWORD, firstName: "Ada" });

        expect(signedUp.status).toBe(201);
        expect(requestsSince(page, 0)).toEqual([["GET", CSRF_TOKEN_PATH, 204], ["POST", "/sign-up", 201]]);
    });

    liveTest("after a sign-in, whose answer carries the session's replaced token, the next write is sent once, with no request for a token and no refusal", async () =>
    {
        const application = await servedApp("voltis-live-auth-client-after-sign-in");
        const userId = await signUpFrom(openedPage(application), "ada@example.test");

        const page = openedPage(application);
        const signedIn = await page.client.post("/sign-in", { email: "ada@example.test", password: PASSWORD });
        const sentBeforeTheWrite = page.browser.requests.length;
        const noted = await page.client.post("/notes");

        expect(signedIn.status).toBe(200);
        expect(noted).toEqual({ ok: true, status: 200, data: { ranAs: { id: userId, email: "ada@example.test" } } });
        expect(requestsSince(page, sentBeforeTheWrite)).toEqual([["POST", "/notes", 200]]);
    });

    liveTest("after a sign-out, forgetCsrfToken() has the next write ask the token route for the new session's token first, and that write is sent once", async () =>
    {
        const page = openedPage(await servedApp("voltis-live-auth-client-forget"));

        await signUpFrom(page, "ada@example.test");

        const signedOut = await page.client.post("/sign-out");

        page.client.forgetCsrfToken();

        const sentBeforeTheSignIn = page.browser.requests.length;
        const signedIn = await page.client.post("/sign-in", { email: "ada@example.test", password: PASSWORD });

        expect([signedOut.status, signedIn.status]).toEqual([204, 200]);
        expect(requestsSince(page, sentBeforeTheSignIn)).toEqual([["GET", CSRF_TOKEN_PATH, 204], ["POST", "/sign-in", 200]]);
    });
});

describe("AuthClientLive — the server's own refusals, through the client's handlers", () =>
{
    LiveApp.installTeardown();

    liveTest("a route that needs a verified address refuses an unverified user: onEmailUnverified runs once, then the call throws EmailUnverifiedError with the 403 and its body", async () =>
    {
        const page = openedPage(await servedApp("voltis-live-auth-client-unverified"));

        await signUpFrom(page, "ada@example.test");

        const refusal = await FailureCapture.rejection(async () => await page.client.get("/verified-only"), EmailUnverifiedError);

        expect(page.handlerCalls).toEqual({ unauthenticated: 0, emailUnverified: 1 });
        expect(refusal.status).toBe(403);
        expect((refusal.body as Record<string, unknown>)["code"]).toBe("email_unverified");
    });

    liveTest("a 401 the server answers once the session was revoked elsewhere runs onUnauthenticated once, then the call throws UnauthenticatedError with the server's body", async () =>
    {
        const application = await servedApp("voltis-live-auth-client-unauthenticated");
        const page = openedPage(application);
        const userId = await signUpFrom(page, "ada@example.test");

        await fetch(new URL(`/operator/users/${userId}/sessions/revoke`, application.serverUrl), { method: "POST" });

        const refusal = await FailureCapture.rejection(async () => await page.client.get("/verified-only"), UnauthenticatedError);

        expect(page.handlerCalls).toEqual({ unauthenticated: 1, emailUnverified: 0 });
        expect(refusal.status).toBe(401);
        expect((refusal.body as Record<string, unknown>)["code"]).toBe("unauthorised");
    });
});
