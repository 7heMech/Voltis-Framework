import { describe, expect, test } from "bun:test";
import type { FixtureOverrides } from "#voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { SessionBrowser } from "#voltis/modules/Testing/Internal/Session/SessionBrowser";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * What the web group and the auth group answer over a real socket, in
 * an app that declares both groups as the shipped template does, names
 * its users table with `Auth.configure()`, keeps no sessions and has no
 * database: `minimal-app` with the `Accounts` and `Users` modules of
 * the `auth-web-group` fixture.
 *
 * With sessions off the CSRF check judges only where a request came
 * from, so this file pins that check, judged against `app.url` and never
 * the address the request was sent to, and the auth group's answers to
 * a guest: a `401` for a script and a redirect to the sign-in page, on
 * `app.url`, for a browser. It also pins that a route given the auth
 * group without the web group is never an open route, and that the web
 * group keeps a guest's answers out of shared caches. The token's own
 * refusals need sessions, and so a database: the live tier has them.
 */

/** `app.url` in `minimal-app`'s config: the origin the CSRF check compares against and the address redirects are built on. */
const APPLICATION_URL = "http://127.0.0.1";

/** What the CSRF check's refusal tells the client, and nothing more. */
const CROSS_SITE_CLIENT_MESSAGE = "The request was sent from another site, so it was refused.";

const AUTH_WEB_GROUP_MODULE_FILES: readonly string[] = [
    "modules/Accounts/AccountsModule.ts",
    "modules/Accounts/Application/Services/HandlerRuns.ts",
    "modules/Accounts/Interface/Routes/accounts.routes.ts",
    "modules/Users/UsersModule.ts",
    "modules/Users/Infrastructure/Persistence/Schema/UsersTable.ts",
];

type ErrorBody = {
    readonly code: string;
    readonly message: string;
};

/** Composes `minimal-app` with the two modules, and serves it on a port the OS picks. */
async function serveAccountsApp(): Promise<FeatureApp>
{
    const overrides: FixtureOverrides = FeatureFixtureComposer.overridesAtTheirPaths("auth-web-group", AUTH_WEB_GROUP_MODULE_FILES);

    return await FeatureApp.serve(await FeatureFixtureComposer.compose("minimal-app", overrides));
}

/** The paths whose route handler ran, in the order they ran, read back from the app. */
async function handlerRunsOf(app: FeatureApp): Promise<readonly string[]>
{
    const answered = await app.fetch("/handler-runs");

    return ((await answered.json()) as { readonly ranFor: readonly string[] }).ranFor;
}

/** Posts a profile change as a page's script would, with the headers that say where it came from. */
async function postProfile(app: FeatureApp, originHeaders: Readonly<Record<string, string>>): Promise<Response>
{
    return await app.fetch("/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json", ...originHeaders },
        body: JSON.stringify({ displayName: "Ada" }),
    });
}

describe("the web group and the auth group over a socket, with sessions off (feature)", () =>
{
    FeatureTestHarness.installIsolation();

    describe("where a request that would change something came from", () =>
    {
        test("a POST its browser marks as from another site is refused with a 403 before its handler runs, and the answer says only that it came from another site", async () =>
        {
            const app = await serveAccountsApp();

            const refused = await postProfile(app, { "Sec-Fetch-Site": "cross-site" });
            const body = await refused.text();

            expect(refused.status).toBe(403);
            expect(JSON.parse(body) as ErrorBody).toMatchObject({ code: "csrf_cross_site_request", message: `403 ${CROSS_SITE_CLIENT_MESSAGE}` });
            expect(body).not.toContain(APPLICATION_URL);
            expect(body).not.toContain("Sec-Fetch-Site");
            expect(await handlerRunsOf(app)).toEqual([]);
        });

        test("an Origin naming the very address the request was sent to is refused when app.url names another: the check reads app.url, never the Host the client sent", async () =>
        {
            const app = await serveAccountsApp();
            const servedOrigin = new URL(app.baseUrl).origin;

            expect(servedOrigin).not.toBe(APPLICATION_URL);

            const refused = await postProfile(app, { "Origin": servedOrigin });

            expect(refused.status).toBe(403);
            expect(((await refused.json()) as ErrorBody).code).toBe("csrf_cross_site_request");
            expect(await handlerRunsOf(app)).toEqual([]);
        });

        test("a POST whose Origin is app.url's reaches its handler with no token, since with sessions off only where it came from is checked", async () =>
        {
            const app = await serveAccountsApp();

            const answered = await postProfile(app, { "Origin": APPLICATION_URL });

            expect(answered.status).toBe(200);
            expect(await answered.json()).toEqual({ saved: true });
            expect(await handlerRunsOf(app)).toEqual(["/profile"]);
        });
    });

    describe("the auth group's answers to a guest", () =>
    {
        test("a script is answered 401 as JSON, and the route's handler never runs", async () =>
        {
            const app = await serveAccountsApp();

            const refused = await app.fetch("/account", { headers: { "Accept": "application/json" } });

            expect(refused.status).toBe(401);
            expect(refused.headers.get("Content-Type")).toContain("application/json");
            expect(((await refused.json()) as ErrorBody).code).toBe("unauthorised");
            expect(await handlerRunsOf(app)).toEqual([]);
        });

        test("a browser asking for a page is sent with a 303 to the sign-in page on app.url, not on the address the request was sent to, carrying the page as next", async () =>
        {
            const app = await serveAccountsApp();

            expect(new URL(app.baseUrl).origin).not.toBe(APPLICATION_URL);

            const redirected = await app.fetch("/account?tab=2", {
                headers: { "Accept": SessionBrowser.BROWSER_PAGE_ACCEPT },
                redirect: "manual",
            });

            expect(redirected.status).toBe(303);
            expect(redirected.headers.get("Location")).toBe(`${APPLICATION_URL}/sign-in?next=%2Faccount%3Ftab%3D2`);
            expect(await handlerRunsOf(app)).toEqual([]);
        });

        test("a route given the auth group without the web group is never an open route: a 500 that names nothing of the server, and its handler never runs", async () =>
        {
            const app = await serveAccountsApp();

            const failed = await app.fetch("/account-without-web-group", { headers: { "Accept": "application/json" } });
            const body = await failed.text();

            expect(failed.status).toBe(500);
            expect((JSON.parse(body) as ErrorBody).code).toBe("internal_server_error");
            expect(body).not.toContain("AuthNotStarted");
            expect(body).not.toContain("HttpGroup");
            expect(body).not.toContain("Middleware");
            expect(await handlerRunsOf(app)).toEqual([]);
        });
    });

    describe("a route in the web group, for a guest", () =>
    {
        test("an answer that declares itself shareable is kept private, while the same declaration outside the web group stands", async () =>
        {
            const app = await serveAccountsApp();

            const inTheWebGroup = await app.fetch("/catalogue");
            const outsideTheWebGroup = await app.fetch("/catalogue-outside-web-group");

            expect(inTheWebGroup.headers.get("Cache-Control")).toBe("private, max-age=60");
            expect(outsideTheWebGroup.headers.get("Cache-Control")).toBe("public, max-age=60");
        });
    });
});
