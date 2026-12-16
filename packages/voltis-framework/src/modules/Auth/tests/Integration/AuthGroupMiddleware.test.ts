import { describe, expect, test } from "bun:test";
import { AuthNotStartedError } from "#voltis/modules/Auth/Errors/AuthNotStartedError";
import { UserSignedInEvent } from "#voltis/modules/Auth/Events/UserSignedInEvent";
import { RequireAuthenticatedUserMiddleware } from "#voltis/modules/Auth/Middleware/RequireAuthenticatedUserMiddleware";
import { RequireGuestMiddleware } from "#voltis/modules/Auth/Middleware/RequireGuestMiddleware";
import { RequireVerifiedEmailMiddleware } from "#voltis/modules/Auth/Middleware/RequireVerifiedEmailMiddleware";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { RouteContext, RouteHandler } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { flushTestLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionBrowser } from "#voltis/modules/Testing/Internal/Session/SessionBrowser";

/**
 * The middleware that guard a route by who is signed in:
 * `RequireAuthenticatedUserMiddleware`, the auth group's, and
 * `RequireGuestMiddleware` and `RequireVerifiedEmailMiddleware`, through
 * the real kernel. A route left open by a forgotten group, or a redirect
 * that carries a visitor off to another site, are the faults these
 * guard against, so this file pins each middleware's answer to a script
 * and to a browser, the `next` a guest's redirect carries and when it
 * carries none, that each throws `AuthNotStartedError` on a route the
 * loader did not run on and answers it with nothing of the server, and
 * how they behave with sessions turned off.
 */

const PASSWORD = "correct horse battery staple";

const BROWSER_PAGE = { Accept: SessionBrowser.BROWSER_PAGE_ACCEPT } as const;

/** A route handler that counts each time it runs in `runs`, and answers who it ran for. */
function answerCountingRunsIn(runs: string[]): RouteHandler
{
    return function answerAfterCountingRun(context: RouteContext): HttpResponse
    {
        runs.push(context.request.path);

        return context.response.json({ user: context.hasAuth() && context.user !== null ? TestUsersTable.rowOf(context.user).email : null });
    };
}

/** A route outside the web group that reads `context.user` and `context.auth`, keeping in `failures` what each threw. */
function readAuthKeepingFailuresIn(failures: unknown[]): RouteHandler
{
    return function readAuthAfterKeepingFailures(context: RouteContext): HttpResponse
    {
        failures.push(
            FailureCapture.thrown(() => context.user, AuthNotStartedError),
            FailureCapture.thrown(() => context.auth, AuthNotStartedError)
        );

        return context.response.noContent();
    };
}

/**
 * A wiring whose users table holds Ada, whose address is not verified,
 * and Grace, whose address is, with the sign-in route and one route for
 * each middleware, each handler counting its runs in `runs`.
 */
async function wiringWithGuardedRoutes(runs: string[], options: AuthTestWiringOptions = {}): Promise<AuthTestWiring>
{
    const wiring = await AuthTestWiring.create(options);
    const passwordHash = await wiring.hashes.make(PASSWORD);
    const answer = answerCountingRunsIn(runs);

    wiring.database.hold(TestUsersTable.TABLE_NAME, [
        TestUsersTable.heldRow({ id: 1, email: "ada@example.test", emailVerifiedAt: null, passwordHash: passwordHash }),
        TestUsersTable.heldRow({ id: 2, email: "grace@example.test", firstName: "Grace", passwordHash: passwordHash }),
    ]);
    wiring.signInRoute();
    wiring.webRoute("GET", "/whoami", answer);
    wiring.authRoute("GET", "/account", answer);
    wiring.authRoute("POST", "/account", answer);
    wiring.webRoute("GET", "/guest-only", answer).middleware(RequireGuestMiddleware);
    wiring.webRoute("GET", "/verified-only", answer).middleware(RequireVerifiedEmailMiddleware);

    return wiring;
}

AuthTestWiring.installIsolation();

describe("RequireAuthenticatedUserMiddleware — the auth group", () =>
{
    test("a guest asking as a script is answered 401 as JSON, and the route's handler never runs", async () =>
    {
        const runs: string[] = [];
        const wiring = await wiringWithGuardedRoutes(runs);

        const refused = await wiring.client().send("GET", "/account");

        expect(refused.response.status).toBe(401);
        expect(refused.response.headers.get("Content-Type")).toContain("application/json");
        expect(runs).toEqual([]);
    });

    test("a guest's browser asking for a page is sent with a 303 to the sign-in page on app.url, carrying the page it asked for as next", async () =>
    {
        const runs: string[] = [];
        const wiring = await wiringWithGuardedRoutes(runs);

        const redirected = await wiring.client().send("GET", "/account?tab=2", { headers: BROWSER_PAGE });

        expect(redirected.response.status).toBe(303);
        expect(redirected.response.headers.get("Location")).toBe(`${AuthTestWiring.APPLICATION_URL}/sign-in?next=%2Faccount%3Ftab%3D2`);
        expect(runs).toEqual([]);
    });

    test("a guest's browser posting to the route is sent to the sign-in page with no next, since only a GET can be gone back to", async () =>
    {
        const runs: string[] = [];
        const wiring = await wiringWithGuardedRoutes(runs);

        const redirected = await wiring.client().send("POST", "/account", { headers: BROWSER_PAGE });

        expect(redirected.response.status).toBe(303);
        expect(redirected.response.headers.get("Location")).toBe(`${AuthTestWiring.APPLICATION_URL}/sign-in`);
        expect(runs).toEqual([]);
    });

    test.each([
        { label: "exactly 2,048 bytes", totalBytes: 2048, carriesNext: true },
        { label: "2,049 bytes", totalBytes: 2049, carriesNext: false },
    ])("a guest's browser asking for an address of $label is sent to the sign-in page with next only while it is a path the rule takes", async ({ totalBytes, carriesNext }) =>
    {
        const runs: string[] = [];
        const wiring = await wiringWithGuardedRoutes(runs);
        const askedFor = `/account?pad=${"a".repeat(totalBytes - "/account?pad=".length)}`;

        const redirected = await wiring.client().send("GET", askedFor, { headers: BROWSER_PAGE });

        expect(redirected.response.headers.get("Location")).toBe(
            carriesNext
                ? `${AuthTestWiring.APPLICATION_URL}/sign-in?next=${encodeURIComponent(askedFor)}`
                : `${AuthTestWiring.APPLICATION_URL}/sign-in`
        );
    });

    test("a signed-in user's request reaches the route's handler", async () =>
    {
        const runs: string[] = [];
        const wiring = await wiringWithGuardedRoutes(runs);
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        const answered = await client.send("GET", "/account");

        expect(answered.response.status).toBe(200);
        expect(runs).toEqual(["/account"]);
    });
});

describe("RequireGuestMiddleware", () =>
{
    test("a guest's request reaches the route's handler", async () =>
    {
        const runs: string[] = [];
        const wiring = await wiringWithGuardedRoutes(runs);

        const answered = await wiring.client().send("GET", "/guest-only");

        expect(answered.response.status).toBe(200);
        expect(runs).toEqual(["/guest-only"]);
    });

    test("a signed-in script is answered 403 with the code already_authenticated, and the handler never runs", async () =>
    {
        const runs: string[] = [];
        const wiring = await wiringWithGuardedRoutes(runs);
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        const refused = await client.send("GET", "/guest-only");

        expect(refused.response.status).toBe(403);
        expect(await refused.response.json()).toMatchObject({ code: "already_authenticated" });
        expect(runs).toEqual([]);
    });

    test("a signed-in browser is sent with a 303 to the home page on app.url", async () =>
    {
        const runs: string[] = [];
        const wiring = await wiringWithGuardedRoutes(runs);
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        const redirected = await client.send("GET", "/guest-only", { headers: BROWSER_PAGE });

        expect(redirected.response.status).toBe(303);
        expect(redirected.response.headers.get("Location")).toBe(`${AuthTestWiring.APPLICATION_URL}/`);
    });
});

describe("RequireVerifiedEmailMiddleware", () =>
{
    test("a guest is answered as the auth group answers one: 401 for a script, and the sign-in page with next for a browser", async () =>
    {
        const runs: string[] = [];
        const wiring = await wiringWithGuardedRoutes(runs);
        const client = wiring.client();

        const asScript = await client.send("GET", "/verified-only");
        const asBrowser = await client.send("GET", "/verified-only", { headers: BROWSER_PAGE });

        expect(asScript.response.status).toBe(401);
        expect([asBrowser.response.status, asBrowser.response.headers.get("Location")]).toEqual([303, `${AuthTestWiring.APPLICATION_URL}/sign-in?next=%2Fverified-only`]);
        expect(runs).toEqual([]);
    });

    test("a script signed in with an unverified address is answered 403 with the code email_unverified, and nothing of the server", async () =>
    {
        const runs: string[] = [];
        const wiring = await wiringWithGuardedRoutes(runs);
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        const refused = await client.send("GET", "/verified-only");
        const body = await refused.response.text();

        expect(refused.response.status).toBe(403);
        expect(JSON.parse(body)).toMatchObject({ code: "email_unverified" });
        expect(body).not.toContain("Middleware");
        expect(body).not.toContain("emailVerifiedAt");
        expect(runs).toEqual([]);
    });

    test("a browser signed in with an unverified address is sent with a 303 to the verify page on app.url", async () =>
    {
        const runs: string[] = [];
        const wiring = await wiringWithGuardedRoutes(runs);
        const client = await wiring.signedInClient("ada@example.test", PASSWORD);

        const redirected = await client.send("GET", "/verified-only", { headers: BROWSER_PAGE });

        expect(redirected.response.status).toBe(303);
        expect(redirected.response.headers.get("Location")).toBe(`${AuthTestWiring.APPLICATION_URL}/verify-email`);
    });

    test("a user whose address is verified reaches the route's handler", async () =>
    {
        const runs: string[] = [];
        const wiring = await wiringWithGuardedRoutes(runs);
        const client = await wiring.signedInClient("grace@example.test", PASSWORD);

        const answered = await client.send("GET", "/verified-only");

        expect(answered.response.status).toBe(200);
        expect(runs).toEqual(["/verified-only"]);
    });
});

describe("a route the loader did not run on", () =>
{
    test.each([
        { name: "RequireAuthenticatedUserMiddleware", middleware: RequireAuthenticatedUserMiddleware },
        { name: "RequireGuestMiddleware", middleware: RequireGuestMiddleware },
        { name: "RequireVerifiedEmailMiddleware", middleware: RequireVerifiedEmailMiddleware },
    ])("$name throws AuthNotStartedError, so a forgotten web group is never an open route: a 500 with nothing of the server, logged for the operator", async ({ name, middleware }) =>
    {
        const runs: string[] = [];
        const wiring = await wiringWithGuardedRoutes(runs);

        wiring.harness.plainRoute("GET", "/bare", answerCountingRunsIn(runs)).middleware(middleware);

        const failed = await wiring.harness.send("/bare", { headers: { Accept: "application/json" } });
        const body = await failed.response.text();

        await flushTestLogger();

        const operatorRecord = wiring.log.records().find((record) => record.level === LogLevel.ERROR && JSON.stringify(record.context).includes("AuthNotStartedError"));

        expect(failed.response.status).toBe(500);
        expect(runs).toEqual([]);
        expect(body).not.toContain("AuthNotStarted");
        expect(body).not.toContain("HttpGroup");
        expect(body).not.toContain("Middleware");
        expect(JSON.stringify(operatorRecord?.context ?? null)).toContain(name);
    });

    test("context.user and context.auth throw AuthNotStartedError, which tells the developer to add the web group", async () =>
    {
        const runs: string[] = [];
        const failures: unknown[] = [];
        const wiring = await wiringWithGuardedRoutes(runs);

        wiring.harness.plainRoute("GET", "/bare-reads", readAuthKeepingFailuresIn(failures));

        await wiring.harness.send("/bare-reads", { headers: { Accept: "application/json" } });

        expect(failures.map((failure) => (failure as AuthNotStartedError).usedMember)).toEqual(["context.user", "context.auth"]);
        expect((failures[0] as AuthNotStartedError).message).toContain("Add HttpGroup.Web to the route's middleware");
    });
});

describe("with sessions turned off", () =>
{
    test("a web route's answer is still kept from shared caches, by the loader alone, since what it answers can depend on who asked: a route that declares itself shareable is made private", async () =>
    {
        const runs: string[] = [];
        const wiring = await wiringWithGuardedRoutes(runs, { sessions: null });
        const answerShareably = (context: RouteContext): HttpResponse => context.response.setHeader("Cache-Control", "public, max-age=60").json({ catalogue: [] });

        wiring.webRoute("GET", "/catalogue", answerShareably);
        wiring.harness.plainRoute("GET", "/catalogue-outside-web-group", answerShareably);

        const inTheWebGroup = await wiring.client().send("GET", "/catalogue");
        const outsideTheWebGroup = await wiring.client().send("GET", "/catalogue-outside-web-group");

        expect(inTheWebGroup.response.headers.get("Cache-Control")).toBe("private, max-age=60");
        expect(outsideTheWebGroup.response.headers.get("Cache-Control")).toBe("public, max-age=60");
    });

    test("every request is a guest's: a route in the web group reads no user, sets no cookie, and a protected route answers 401", async () =>
    {
        const runs: string[] = [];
        const wiring = await wiringWithGuardedRoutes(runs, { sessions: null });
        const client = wiring.client();

        const seen = await client.send("GET", "/whoami");
        const refused = await client.send("GET", "/account");

        expect(await seen.response.json()).toEqual({ user: null });
        expect(seen.setCookies).toEqual([]);
        expect(refused.response.status).toBe(401);
    });

    test("a sign-in fails loudly, with a 500 that names nothing of the server, and signs nobody in", async () =>
    {
        const runs: string[] = [];
        const wiring = await wiringWithGuardedRoutes(runs, { sessions: null });

        const failed = await wiring.client().send("POST", AuthTestWiring.SIGN_IN_PATH, { json: { email: "ada@example.test", password: PASSWORD }, sendsCsrfToken: false });
        const body = await failed.response.text();

        await flushTestLogger();

        const operatorRecord = wiring.log.records().find((record) => record.level === LogLevel.ERROR);

        expect(failed.response.status).toBe(500);
        expect(failed.setCookies).toEqual([]);
        expect(body).not.toContain("Session");
        expect(wiring.events.eventsOf(UserSignedInEvent)).toEqual([]);
        expect(JSON.stringify(operatorRecord?.context ?? null)).toContain("SessionNotStartedError");
    });
});
