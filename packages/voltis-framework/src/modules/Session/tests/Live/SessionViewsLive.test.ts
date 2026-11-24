import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { RequestFailedError } from "@voltis/modules/Client/Errors/RequestFailedError";
import type { ClientPage } from "@voltis/modules/Client/Types/ClientPage";
import { VoltisClient } from "@voltis/modules/Client/VoltisClient";
import type { Application } from "@voltis/modules/System/Application";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { SessionLiveApp } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";
import type { SessionLiveAnswer, SessionLiveRequest } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

// Views and a stored session, end to end: a booted app served on a
// socket, its sessions in Postgres, its pages asked for as a browser asks
// for them. The units below prove each piece; this file proves what only
// a stored session over a real socket shows: a form that failed
// validation sent back to itself with its input and its messages, the
// CSRF token a page carries being the one the session stored, pages and
// files that must store nothing storing nothing, and the browser client
// sending back a token the server accepts.
//
// The app is booted once for the file and its table emptied before each
// case: booting costs a pool and a table install, and no case changes
// anything but the table's rows.
//
// Runs only under the open gate (`bun run test:session:live`); under
// `test:all` every case skips and the hooks return before any socket.

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "session_views" });

/** The app's own address, as `config/app.ts` names it, which a Referer must name for a redirect back to follow it. */
const APP_ORIGIN = "http://127.0.0.1";

/** The key the session stores its CSRF token under. */
const CSRF_TOKEN_KEY = "$csrf_token";

const SESSION_VIEWS_FILES: readonly string[] = [
    "modules/SessionViews/SessionViewsModule.ts",
    "modules/SessionViews/Interface/Requests/EventFormRequest.ts",
    "modules/SessionViews/Interface/Routes/session-views.routes.ts",
    "modules/SessionViews/Interface/Views/EventFormView.ts",
    "modules/SessionViews/Interface/Views/PlainPageView.ts",
    "modules/SessionViews/Interface/Views/ShellView.ts",
    "public/robots.txt",
];

let application: Application | null = null;

function app(): Application
{
    if (application === null)
    {
        throw new Error("The session views live app was not served.");
    }

    return application;
}

/** The views module and the public file, laid over the session live app. */
function sessionViewsOverrides(): FixtureOverrides
{
    return Object.fromEntries(SESSION_VIEWS_FILES.map((relativePath) => [
        relativePath,
        { copyFrom: fileURLToPath(new URL(`../fixtures/session-live-app/overrides/${relativePath}`, import.meta.url)) },
    ]));
}

/** One request to the app, sent as a browser asking for a page sends it. */
async function sendForPage(method: string, path: string, request: SessionLiveRequest = {}): Promise<SessionLiveAnswer>
{
    return await SessionLiveApp.send(app(), method, path, { ...request, headers: { "Accept": "text/html", ...(request.headers ?? {}) } });
}

/** The session cookie an answer set, which it must have set. */
function cookieSetBy(answer: SessionLiveAnswer): string
{
    const cookie = SessionLiveApp.sessionCookieOf(answer);

    if (cookie === null)
    {
        throw new Error(`The answer to a request set no session cookie (status ${answer.status}).`);
    }

    return cookie;
}

/** Every stored session, as the server holds it, read through the admin connection. */
async function storedSessions(): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return (await harness.adminExecute(
        `select id, payload, last_activity_at, expires_at from "${harness.schemaName}"."sessions" order by created_at, id`
    )).rows;
}

/** The CSRF token the one stored session holds. */
async function storedCsrfToken(): Promise<unknown>
{
    const sessions = await storedSessions();

    if (sessions.length !== 1)
    {
        throw new Error(`Expected one stored session, found ${sessions.length}.`);
    }

    return (sessions[0]?.["payload"] as Readonly<Record<string, unknown>>)[CSRF_TOKEN_KEY];
}

/** The token a page's `csrf-token` meta tag holds, or `null` for a page with none. */
function metaTokenOf(page: string): string | null
{
    return /<meta name="csrf-token" content="([^"]*)">/u.exec(page)?.[1] ?? null;
}

/** The token a page's hidden `_token` field holds, or `null` for a page with none. */
function inputTokenOf(page: string): string | null
{
    return /<input type="hidden" name="_token" value="([^"]*)">/u.exec(page)?.[1] ?? null;
}

/** The `value` of the input whose id is `fieldId`, read from a served page. */
function inputValueOf(page: string, fieldId: string): string | null
{
    const input = new RegExp(`<input id="${fieldId}"[^>]*>`, "u").exec(page)?.[0] ?? "";

    return /value="([^"]*)"/u.exec(input)?.[1] ?? null;
}

/** The text of the paragraph whose id is `paragraphId`, read from a served page. */
function paragraphTextOf(page: string, paragraphId: string): string | null
{
    return new RegExp(`<p id="${paragraphId}">([^<]*)</p>`, "u").exec(page)?.[1] ?? null;
}

/** A browser page for `VoltisClient`: the app's origin, and the meta tags of the HTML the server sent, found as `querySelector()` finds them. */
function pageServedAs(html: string): ClientPage
{
    const token = metaTokenOf(html);

    return {
        location: { origin: new URL(app().serverUrl).origin },
        document: {
            querySelector: function (selectors: string)
            {
                return selectors === "meta[name=\"csrf-token\"]" && token !== null
                    ? { getAttribute: (attributeName: string) => (attributeName === "content" ? token : null) }
                    : null;
            },
        },
    };
}

/**
 * A client sending through Bun's own `fetch`, with the browser's cookie
 * added as a browser adds it to a request to the page's own origin, and
 * every request's headers recorded.
 */
function clientFor(html: string, cookie: string, sentHeaders: Array<Readonly<Record<string, string>>>): VoltisClient
{
    return new VoltisClient({
        page: pageServedAs(html),
        fetch: async (address, init) =>
        {
            const headers = { ...Object.fromEntries(new Headers(init.headers).entries()), cookie: cookie };

            sentHeaders.push(headers);

            return await fetch(address, { ...init, headers: headers });
        },
    });
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    application = await SessionLiveApp.serve(harness, "voltis-live-session-views", sessionViewsOverrides());
});

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw(`truncate "${harness.schemaName}"."sessions"`);
});

afterAll(async () =>
{
    await LiveApp.shutdownAll();
    resetFrameworkGlobals();
    await harness.stop();
});

describe("views and a stored session over a real socket", () =>
{
    liveTest("a form that fails validation is sent back to itself with a 303, and the next GET shows its input and its messages, never the password", async () =>
    {
        const formPage = await sendForPage("GET", "/v/form");
        const cookie = cookieSetBy(formPage);
        const submitted = await sendForPage("POST", "/v/form", {
            cookie: cookie,
            headers: { "Content-Type": "application/x-www-form-urlencoded", "Referer": `${APP_ORIGIN}/v/form` },
            body: new URLSearchParams({ _token: inputTokenOf(formPage.body) ?? "", title: "ab", password: "hunter2" }).toString(),
        });
        const shownAgain = await sendForPage("GET", "/v/form", { cookie: cookie });

        expect([submitted.status, submitted.headers.get("Location")]).toEqual([303, `${APP_ORIGIN}/v/form`]);
        expect(inputValueOf(shownAgain.body, "title")).toBe("ab");
        expect(paragraphTextOf(shownAgain.body, "title-errors")).toBe("Must be at least 3 characters.");
        expect(paragraphTextOf(shownAgain.body, "password-errors")).toBe("Must be at least 12 characters.");
        expect(inputValueOf(shownAgain.body, "password")).toBe("");
        expect(shownAgain.body).not.toContain("hunter2");
        expect(JSON.stringify(await storedSessions())).not.toContain("hunter2");
    });

    liveTest("the messages are shown once: the page after the next has no input and no messages", async () =>
    {
        const formPage = await sendForPage("GET", "/v/form");
        const cookie = cookieSetBy(formPage);

        await sendForPage("POST", "/v/form", {
            cookie: cookie,
            headers: { "Content-Type": "application/x-www-form-urlencoded", "Referer": `${APP_ORIGIN}/v/form` },
            body: new URLSearchParams({ _token: inputTokenOf(formPage.body) ?? "", title: "ab", password: "hunter2" }).toString(),
        });
        await sendForPage("GET", "/v/form", { cookie: cookie });

        const pageAfterNext = await sendForPage("GET", "/v/form", { cookie: cookie });

        expect(inputValueOf(pageAfterNext.body, "title")).toBe("");
        expect(paragraphTextOf(pageAfterNext.body, "title-errors")).toBe("");
    });

    liveTest("csrfMetaTag() and csrfInputField() carry the token the stored session holds", async () =>
    {
        const formPage = await sendForPage("GET", "/v/form");
        const storedToken = await storedCsrfToken();

        expect(typeof storedToken).toBe("string");
        expect(metaTokenOf(formPage.body)).toBe(storedToken as string);
        expect(inputTokenOf(formPage.body)).toBe(storedToken as string);
    });

    describe("what stores no session", () =>
    {
        liveTest("a page that calls no session helper, on a route with a session, stores no row and sets no cookie", async () =>
        {
            const plainPage = await sendForPage("GET", "/v/plain");

            expect(plainPage.status).toBe(200);
            expect(plainPage.setCookies).toEqual([]);
            expect(await storedSessions()).toEqual([]);
        });

        liveTest("a public file request stores no row and sets no cookie", async () =>
        {
            const robots = await sendForPage("GET", "/robots.txt");

            expect([robots.status, robots.body]).toEqual([200, "User-agent: *\nDisallow:\n"]);
            expect(robots.setCookies).toEqual([]);
            expect(await storedSessions()).toEqual([]);
        });

        liveTest("a public file request from a browser that holds a session leaves its stored row as it was and sets no cookie", async () =>
        {
            const cookie = cookieSetBy(await sendForPage("GET", "/v/form"));
            const before = await storedSessions();

            await Bun.sleep(20);

            const robots = await sendForPage("GET", "/robots.txt", { cookie: cookie });

            expect(robots.status).toBe(200);
            expect(robots.setCookies).toEqual([]);
            expect(await storedSessions()).toEqual(before);
        });
    });

    describe("pages inside the session's group", () =>
    {
        liveTest("a declared page loads the shell with the stored session's token", async () =>
        {
            const shell = await sendForPage("GET", "/v/page");

            expect(shell.status).toBe(200);
            expect(SessionLiveApp.sessionCookieOf(shell)).not.toBeNull();
            expect(metaTokenOf(shell.body)).toBe(await storedCsrfToken() as string);
        });

        liveTest("the fallback, registered in the group, answers a page with no route with the shell, a 404 and the stored session's token", async () =>
        {
            const shell = await sendForPage("GET", "/v/nowhere/at-all");

            expect(shell.status).toBe(404);
            expect(shell.headers.get("Vary")).toContain("Accept");
            expect(shell.body).toContain("<div id=\"app\"></div>");
            expect(metaTokenOf(shell.body)).toBe(await storedCsrfToken() as string);
        });
    });

    describe("the browser client and the page's token", () =>
    {
        liveTest("a client reading its token from the served page sends an X-CSRF-Token that a route checking it with verifyCsrfToken() accepts", async () =>
        {
            const shell = await sendForPage("GET", "/v/page");
            const sentHeaders: Array<Readonly<Record<string, string>>> = [];
            const client = clientFor(shell.body, cookieSetBy(shell), sentHeaders);

            const response = await client.post<{ readonly accepted: boolean }>("/v/check", {});

            expect(response).toEqual({ ok: true, status: 200, data: { accepted: true } });
            expect(sentHeaders[0]?.["x-csrf-token"]).toBe(metaTokenOf(shell.body) ?? "no token in the page");
        });

        liveTest("a page with no token tag sends none, and the same route refuses the request", async () =>
        {
            const cookie = cookieSetBy(await sendForPage("GET", "/v/page"));
            const plainPage = await sendForPage("GET", "/v/plain", { cookie: cookie });
            const sentHeaders: Array<Readonly<Record<string, string>>> = [];
            const client = clientFor(plainPage.body, cookie, sentHeaders);

            const failure = await FailureCapture.rejection(async () => await client.post("/v/check", {}), RequestFailedError);

            expect([failure.status, failure.body]).toEqual([403, { accepted: false }]);
            expect(sentHeaders[0]?.["x-csrf-token"]).toBeUndefined();
            expect(metaTokenOf(plainPage.body)).toBeNull();
        });
    });
});
