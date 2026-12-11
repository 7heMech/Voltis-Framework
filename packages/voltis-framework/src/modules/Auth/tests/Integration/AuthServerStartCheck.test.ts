import { describe, expect, test } from "bun:test";

import { AuthNotConfiguredError } from "#voltis/modules/Auth/Errors/AuthNotConfiguredError";
import { LoadAuthenticatedUserMiddleware } from "#voltis/modules/Auth/Middleware/LoadAuthenticatedUserMiddleware";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { RouteContext } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { SessionMiddleware } from "#voltis/modules/Session/Middleware/SessionMiddleware";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { warningsCapturedBy } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The checks the server makes of the auth and session bindings as it
 * starts, through `AuthLifecycle.checkBeforeServing()` with the routes
 * `Router.servedRoutes()` lists, as `ServerManager` calls it. A route that
 * loads the signed-in user in an app that never called
 * `Auth.configure()` would fail on every request, so the server does not
 * start; an app that uses no auth takes the loader out and starts. In
 * production a signed-in app whose `app.url` is not https is warned of,
 * since its session cookie and every link an auth mail carries would
 * travel in the clear. The session's own check, made beside it, names a
 * route that keeps a session and can change something with no CSRF
 * check.
 */

AuthTestWiring.installIsolation();

const INSECURE_URL_WARNING = "app.url is not an https address, and this app signs users in.";

const UNPROTECTED_SESSION_ROUTES = "These routes keep a session and can change something, and no CSRF token is checked on them";

function answerNothing(context: RouteContext): HttpResponse
{
    return context.response.noContent();
}

/**
 * What the server does as it starts: the routes are compiled with the
 * kernel, and each binding is handed every route it will answer, with
 * its built middleware, the session's first, as `ServerManager` hands
 * them over.
 */
function checkAsTheServerStarts(wiring: AuthTestWiring): void
{
    wiring.harness.kernel();

    const servedRoutes = wiring.harness.router.servedRoutes(wiring.harness.middlewareGlobalRegistry);

    wiring.sessions?.lifecycle.checkBeforeServing(servedRoutes);
    wiring.lifecycle.checkBeforeServing(servedRoutes);
}

async function warningsLogged(wiring: AuthTestWiring, fragment: string): Promise<readonly { readonly message: string; readonly context: unknown }[]>
{
    return (await warningsCapturedBy(wiring.log)).filter((warning) => warning.message.includes(fragment));
}

/** A wiring with no Session module, so the token route the wiring adds for a session, which loads the user, is not there. */
async function wiringWithNoSessions(options: AuthTestWiringOptions = {}): Promise<AuthTestWiring>
{
    return await AuthTestWiring.create({ sessions: null, ...options });
}

describe("as the server starts — an app that never called Auth.configure()", () =>
{
    test("a route that loads the signed-in user stops the server, naming the call to add", async () =>
    {
        const wiring = await wiringWithNoSessions({ configuresAuth: false });

        wiring.webRoute("GET", "/account", answerNothing);

        const refusal = FailureCapture.thrown(() => checkAsTheServerStarts(wiring), AuthNotConfiguredError);

        expect(refusal.usedBy).toBe("A route that runs LoadAuthenticatedUserMiddleware");
        expect(refusal.message).toContain("Call Auth.configure({ users }) once, in the boot() of the module that declares the users table.");
    });

    test("a loader reached through a group's middleware stops the server too: what counts is what runs for the route", async () =>
    {
        const wiring = await wiringWithNoSessions({ configuresAuth: false });

        wiring.harness.router.group({ middleware: [LoadAuthenticatedUserMiddleware] }, (group) =>
        {
            group.get("/grouped", answerNothing);
        });

        expect(FailureCapture.thrown(() => checkAsTheServerStarts(wiring), AuthNotConfiguredError).usedBy)
            .toBe("A route that runs LoadAuthenticatedUserMiddleware");
    });

    test("a loader registered as global middleware stops the server, since the served list holds the global ones", async () =>
    {
        const wiring = await wiringWithNoSessions({ configuresAuth: false });

        wiring.harness.middlewareGlobalRegistry.registerBeforeMiddleware(LoadAuthenticatedUserMiddleware);
        wiring.harness.plainRoute("GET", "/health", answerNothing);

        expect(() => checkAsTheServerStarts(wiring)).toThrow(AuthNotConfiguredError);
    });

    test("an app whose routes load no user starts: an app that uses no auth takes the loader out, and nothing is asked of it", async () =>
    {
        const wiring = await wiringWithNoSessions({ configuresAuth: false });

        wiring.harness.plainRoute("GET", "/health", answerNothing);

        expect(() => checkAsTheServerStarts(wiring)).not.toThrow();
    });

    test("a route whose stack took the loader out with withoutMiddleware() does not stop the server, since it does not run there", async () =>
    {
        const wiring = await wiringWithNoSessions({ configuresAuth: false });

        wiring.harness.router.group({ middleware: [LoadAuthenticatedUserMiddleware] }, (group) =>
        {
            group.get("/public", answerNothing).withoutMiddleware(LoadAuthenticatedUserMiddleware);
        });

        expect(() => checkAsTheServerStarts(wiring)).not.toThrow();
    });

    test("an app that called Auth.configure() starts with a loader route", async () =>
    {
        const wiring = await wiringWithNoSessions();

        wiring.webRoute("GET", "/account", answerNothing);

        expect(() => checkAsTheServerStarts(wiring)).not.toThrow();
    });
});

describe("as the server starts — app.url in production", () =>
{
    test("an app.url that is not https is warned of once, in a signed-in app in production", async () =>
    {
        const wiring = await AuthTestWiring.create({ app: { environment: "production", url: "http://app.test" } });

        wiring.webRoute("GET", "/account", answerNothing);
        checkAsTheServerStarts(wiring);

        expect(await warningsLogged(wiring, INSECURE_URL_WARNING)).toHaveLength(1);
    });

    test.each([
        ["an https address", "https://app.test"],
        ["one written in capitals", "HTTPS://APP.TEST"],
        ["one with white space around it", "  https://app.test  "],
    ])("%s is not warned of", async (_label, applicationUrl) =>
    {
        const wiring = await AuthTestWiring.create({ app: { environment: "production", url: applicationUrl } });

        wiring.webRoute("GET", "/account", answerNothing);
        checkAsTheServerStarts(wiring);

        expect(await warningsLogged(wiring, INSECURE_URL_WARNING)).toEqual([]);
    });

    test("an address that only holds https later, as a path or a host, is warned of: the scheme is what is judged", async () =>
    {
        const wiring = await AuthTestWiring.create({ app: { environment: "production", url: "http://https.app.test/https://" } });

        wiring.webRoute("GET", "/account", answerNothing);
        checkAsTheServerStarts(wiring);

        expect(await warningsLogged(wiring, INSECURE_URL_WARNING)).toHaveLength(1);
    });

    test("outside production an http address is not warned of, since development runs on one", async () =>
    {
        const wiring = await AuthTestWiring.create({ app: { environment: "local", url: "http://app.test" } });

        wiring.webRoute("GET", "/account", answerNothing);
        checkAsTheServerStarts(wiring);

        expect(await warningsLogged(wiring, INSECURE_URL_WARNING)).toEqual([]);
    });

    test("an app in production that signs nobody in, with no loader route, is not warned of its http address", async () =>
    {
        const wiring = await wiringWithNoSessions({ app: { environment: "production", url: "http://app.test" } });

        wiring.harness.plainRoute("GET", "/health", answerNothing);
        checkAsTheServerStarts(wiring);

        expect(await warningsLogged(wiring, INSECURE_URL_WARNING)).toEqual([]);
    });
});

describe("as the server starts — the session's own check, beside auth's", () =>
{
    test("a route that keeps a session and can change something with no CSRF check is named in a warning", async () =>
    {
        const wiring = await AuthTestWiring.create();

        wiring.harness.plainRoute("POST", "/keeps-a-session", answerNothing).middleware(SessionMiddleware);
        checkAsTheServerStarts(wiring);

        const warnings = await warningsLogged(wiring, UNPROTECTED_SESSION_ROUTES);

        expect(warnings).toHaveLength(1);
        expect(warnings[0]?.context).toEqual({ routes: ["POST /keeps-a-session"] });
    });

    test("the web group's routes, which check the token after starting the session, are not named", async () =>
    {
        const wiring = await AuthTestWiring.create();

        wiring.webRoute("POST", "/profile", answerNothing);
        checkAsTheServerStarts(wiring);

        expect(await warningsLogged(wiring, UNPROTECTED_SESSION_ROUTES)).toEqual([]);
    });

    test("a GET route that keeps a session without the check is not named, since it changes nothing", async () =>
    {
        const wiring = await AuthTestWiring.create();

        wiring.harness.plainRoute("GET", "/reads-a-session", answerNothing).middleware(SessionMiddleware);
        checkAsTheServerStarts(wiring);

        expect(await warningsLogged(wiring, UNPROTECTED_SESSION_ROUTES)).toEqual([]);
    });
});
