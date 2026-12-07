import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { VoltisClient } from "@voltis/modules/Client/VoltisClient";
import { CsrfTokenMask } from "@voltis/modules/Session/Csrf/CsrfTokenMask";
import { CsrfTokenNames } from "@voltis/modules/Session/Csrf/CsrfTokenNames";
import type { Application } from "@voltis/modules/System/Application";
import { CookieKeepingFetch } from "@voltis/modules/Testing/Internal/Client/CookieKeepingFetch";
import { FakeClientPage } from "@voltis/modules/Testing/Internal/Client/FakeClientPage";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveAppBase } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { FixtureComposer } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { SessionLiveApp } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";
import type { SessionLiveAnswer, SessionLiveRequest } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * The CSRF check over a real socket, with every session stored in
 * Postgres. The default suite pins each rule of the check over an
 * in-memory store; this file shows what only the real stack shows: a
 * refused write leaving the stored session's row as it was, a refused
 * request that is not the application's own page storing no row at all,
 * counted in the sessions table, each way a token is refused against a
 * session read back from that table, reads from another site shown no
 * token and given no CORS permission, a GET that `_method` cannot turn
 * into a write, and the browser client asking the token route once for
 * writes it starts at once, so the table holds one session for them.
 *
 * The app is the session live app with method spoofing on and the
 * `CsrfProbe` module's routes, each behind the session and the CSRF
 * check: a note kept in the session, written, read and removed. It is
 * booted once for the file and its sessions table emptied before each
 * case, since no case changes anything but the table's rows.
 *
 * Runs only under the open gate (`bun run test:session:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "session_csrf" });

/** The session live app's fixture folder, where the CSRF probe's files are committed. */
const SESSION_LIVE_BASE: LiveAppBase = {
    fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
    fixtureName: "session-live-app",
};

/** The `CsrfProbe` module's files, laid over the session live app's own. */
const CSRF_PROBE_FILES: readonly string[] = [
    "modules/CsrfProbe/CsrfProbeModule.ts",
    "modules/CsrfProbe/Interface/Routes/csrf-probe.routes.ts",
];

/** The headers a browser adds to a request a page of the application's own makes. */
const OWN_PAGE: Readonly<Record<string, string>> = { "Sec-Fetch-Site": "same-origin" };

/** The headers a browser adds to a request a page on another site makes. */
const ANOTHER_SITE: Readonly<Record<string, string>> = { "Sec-Fetch-Site": "cross-site", "Origin": "https://elsewhere.example" };

/**
 * The header a browser adds to a request a page on a sibling subdomain of
 * the same site makes. `Sec-Fetch-Site` decides alone when it is sent,
 * and the app's own address is an IP, which has no subdomains to name in
 * an `Origin`.
 */
const SIBLING_SUBDOMAIN: Readonly<Record<string, string>> = { "Sec-Fetch-Site": "same-site" };

/** An older browser's request from another site, which sends `Origin` and no `Sec-Fetch-Site`. */
const ANOTHER_SITE_BY_ORIGIN_ALONE: Readonly<Record<string, string>> = { "Origin": "https://elsewhere.example" };

const JSON_BODY: Readonly<Record<string, string>> = { "Content-Type": "application/json" };

/** The key the session stores its CSRF token under. */
const CSRF_TOKEN_KEY = "$csrf_token";

/** The note kept in a visitor's session before a refused write tries to change it. */
const KEPT_NOTE = "kept before the refused write";

/** How long the app's boot, with its table installed, may take in the file's set-up. */
const BOOT_TIMEOUT_MS = 30_000;

/** The writes the browser client starts at once from a page with no token, by number. */
const WRITES_STARTED_AT_ONCE: readonly number[] = [1, 2, 3, 4, 5];

/** A visitor of the application's own page with a stored session: its cookie, and the token the last answer it was given carried. */
type Visitor = {
    readonly cookie: string;
    readonly token: string;
};

let application: Application | null = null;

/** The app served for the file. */
function app(): Application
{
    if (application === null)
    {
        throw new Error("The CSRF live app was not served.");
    }

    return application;
}

/** One request to the app. */
async function send(method: string, path: string, request: SessionLiveRequest = {}): Promise<SessionLiveAnswer>
{
    return await SessionLiveApp.send(app(), method, path, request);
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

/** The CSRF token an answer carried, which it must have carried. */
function tokenCarriedBy(answer: SessionLiveAnswer): string
{
    const token = answer.headers.get(CsrfTokenNames.HEADER_NAME);

    if (token === null)
    {
        throw new Error(`The answer to a request carried no CSRF token (status ${answer.status}).`);
    }

    return token;
}

/**
 * A visitor who asked the token route from the application's own page
 * and then wrote `note` into the session with that token, so its stored
 * session holds the note and a token.
 */
async function visitorWithNote(note: string): Promise<Visitor>
{
    const tokenAnswer = await send("GET", "/c/csrf-token", { headers: OWN_PAGE });
    const cookie = cookieSetBy(tokenAnswer);
    const written = await send("POST", "/c/note", {
        cookie: cookie,
        headers: { ...OWN_PAGE, ...JSON_BODY, [CsrfTokenNames.HEADER_NAME]: tokenCarriedBy(tokenAnswer) },
        body: JSON.stringify({ note: note }),
    });

    if (written.status !== 200)
    {
        throw new Error(`A visitor's note could not be written: the write was answered ${written.status}, ${written.body}`);
    }

    return { cookie: cookie, token: tokenCarriedBy(written) };
}

/** A write of a new note, with the visitor's cookie and the headers given, and no token unless the headers carry one. */
async function writeNoteAs(cookie: string | null, headers: Readonly<Record<string, string>>): Promise<SessionLiveAnswer>
{
    return await send("POST", "/c/note", { cookie: cookie, headers: { ...headers, ...JSON_BODY }, body: JSON.stringify({ note: "changed by the refused write" }) });
}

/** The note the session behind `cookie` holds now, as the app reads it from the application's own page. */
async function noteTheSessionHolds(cookie: string): Promise<unknown>
{
    return (JSON.parse((await send("GET", "/c/note", { cookie: cookie, headers: OWN_PAGE })).body) as { readonly note: unknown }).note;
}

/** Every stored session's id, user and payload, as the sessions table holds them, oldest first. */
async function storedSessions(): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return (await harness.adminExecute(`select id, user_id, payload from ${harness.qualifiedName("sessions")} order by created_at, id`)).rows;
}

/** How many sessions the sessions table holds. */
async function storedSessionCount(): Promise<number>
{
    return Number((await harness.adminExecute(`select count(*) as total from ${harness.qualifiedName("sessions")}`)).rows[0]?.["total"]);
}

/** The CSRF token the one stored session holds, read from its row, as the sessions table stores it. */
async function tokenOfTheOneStoredSession(): Promise<string>
{
    const storedTokens = (await storedSessions()).map((row) => (row["payload"] as Readonly<Record<string, unknown>>)[CSRF_TOKEN_KEY]);
    const [storedToken] = storedTokens;

    if (storedTokens.length !== 1 || typeof storedToken !== "string")
    {
        throw new Error(`The sessions table holds ${storedTokens.length} session(s), not the one stored session with a token this case reads.`);
    }

    return storedToken;
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    application = await SessionLiveApp.serve(harness, "voltis-live-session-csrf", {
        ...LiveApp.overridesAtTheirPaths(CSRF_PROBE_FILES, SESSION_LIVE_BASE),
        "config/http.ts": { copyFrom: LiveApp.overridePath("config/http-method-spoofing.ts", SESSION_LIVE_BASE) },
    });
}, BOOT_TIMEOUT_MS);

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw(`truncate ${harness.qualifiedName("sessions")}`);
});

afterAll(async () =>
{
    try
    {
        await LiveApp.shutdownAll();
    }
    finally
    {
        resetFrameworkGlobals();
        await FixtureComposer.removeAll();
        await harness.stop();
    }
});

describe("a refused write leaves the stored session as it was", () =>
{
    liveTest("a write from the application's own page that sends no token is refused as a token mismatch, and the session still holds its note", async () =>
    {
        const visitor = await visitorWithNote(KEPT_NOTE);
        const storedBefore = await storedSessions();

        const refused = await writeNoteAs(visitor.cookie, OWN_PAGE);

        expect([refused.status, SessionLiveApp.errorCodeOf(refused)]).toEqual([403, "csrf_token_mismatch"]);
        expect(await storedSessions()).toEqual(storedBefore);
        expect(await noteTheSessionHolds(visitor.cookie)).toBe(KEPT_NOTE);
    });

    liveTest("a write carrying another visitor's token, which that visitor's own stored session accepts, is refused for this session, and neither session changes", async () =>
    {
        const visitor = await visitorWithNote(KEPT_NOTE);
        const otherVisitor = await visitorWithNote("the other visitor's note");
        const storedBefore = await storedSessions();

        const refused = await writeNoteAs(visitor.cookie, { ...OWN_PAGE, [CsrfTokenNames.HEADER_NAME]: otherVisitor.token });

        expect([refused.status, SessionLiveApp.errorCodeOf(refused)]).toEqual([403, "csrf_token_mismatch"]);
        expect(await storedSessions()).toEqual(storedBefore);
        expect(await noteTheSessionHolds(visitor.cookie)).toBe(KEPT_NOTE);

        // The token is a true one: it passes for the session it belongs to.
        const acceptedForItsOwnSession = await writeNoteAs(otherVisitor.cookie, { ...OWN_PAGE, [CsrfTokenNames.HEADER_NAME]: otherVisitor.token });

        expect(acceptedForItsOwnSession.status).toBe(200);
    });

    liveTest("the token a session held before a user was attached to it is refused once the sign-in has replaced it, and the token the sign-in's answer carried passes", async () =>
    {
        const visitor = await visitorWithNote(KEPT_NOTE);
        const tokenBeforeSignIn = await tokenOfTheOneStoredSession();
        const signedIn = await send("POST", "/c/sign-in", {
            cookie: visitor.cookie,
            headers: { ...OWN_PAGE, [CsrfTokenNames.HEADER_NAME]: visitor.token, "X-User-Id": "7" },
        });
        const signedInCookie = cookieSetBy(signedIn);
        const refused = await writeNoteAs(signedInCookie, { ...OWN_PAGE, [CsrfTokenNames.HEADER_NAME]: visitor.token });

        expect(signedIn.status).toBe(200);
        expect([refused.status, SessionLiveApp.errorCodeOf(refused)]).toEqual([403, "csrf_token_mismatch"]);
        expect(await tokenOfTheOneStoredSession()).not.toBe(tokenBeforeSignIn);
        expect(await noteTheSessionHolds(signedInCookie)).toBe(KEPT_NOTE);

        const accepted = await writeNoteAs(signedInCookie, { ...OWN_PAGE, [CsrfTokenNames.HEADER_NAME]: tokenCarriedBy(signedIn) });

        expect(accepted.status).toBe(200);
    });

    liveTest("the token exactly as the sessions table stores it, sent without a disguise, is refused: only a disguise of it passes", async () =>
    {
        const visitor = await visitorWithNote(KEPT_NOTE);
        const storedToken = await tokenOfTheOneStoredSession();
        const storedBefore = await storedSessions();

        const refused = await writeNoteAs(visitor.cookie, { ...OWN_PAGE, [CsrfTokenNames.HEADER_NAME]: storedToken });

        expect([refused.status, SessionLiveApp.errorCodeOf(refused)]).toEqual([403, "csrf_token_mismatch"]);
        expect(await storedSessions()).toEqual(storedBefore);
        expect(await noteTheSessionHolds(visitor.cookie)).toBe(KEPT_NOTE);
    });

    liveTest.each([
        ["a page on another site", ANOTHER_SITE],
        ["a page on a sibling subdomain of the same site", SIBLING_SUBDOMAIN],
        ["an older browser's page on another site, which sends Origin alone", ANOTHER_SITE_BY_ORIGIN_ALONE],
    ])("a write from %s, with the session's cookie and its true token, is refused for where it came from, is shown no token, and the session still holds its note", async (_origin, originHeaders) =>
    {
        const visitor = await visitorWithNote(KEPT_NOTE);
        const storedBefore = await storedSessions();

        const refused = await writeNoteAs(visitor.cookie, { ...originHeaders, [CsrfTokenNames.HEADER_NAME]: visitor.token });

        expect([refused.status, SessionLiveApp.errorCodeOf(refused)]).toEqual([403, "csrf_cross_site_request"]);
        expect(refused.headers.get(CsrfTokenNames.HEADER_NAME)).toBeNull();
        expect(await storedSessions()).toEqual(storedBefore);
        expect(await noteTheSessionHolds(visitor.cookie)).toBe(KEPT_NOTE);
    });

    liveTest("a write that says nothing of where it came from and sends no token is refused as a token mismatch, though it carries the session's cookie, and the session still holds its note", async () =>
    {
        const visitor = await visitorWithNote(KEPT_NOTE);
        const storedBefore = await storedSessions();

        const refused = await writeNoteAs(visitor.cookie, {});

        expect([refused.status, SessionLiveApp.errorCodeOf(refused)]).toEqual([403, "csrf_token_mismatch"]);
        expect(await storedSessions()).toEqual(storedBefore);
        expect(await noteTheSessionHolds(visitor.cookie)).toBe(KEPT_NOTE);
    });
});

describe("a refused write from a visitor with no session", () =>
{
    liveTest.each([
        ["a page on another site", ANOTHER_SITE, "csrf_cross_site_request"],
        ["a page on a sibling subdomain of the same site", SIBLING_SUBDOMAIN, "csrf_cross_site_request"],
        ["an older browser's page on another site, which sends Origin alone", ANOTHER_SITE_BY_ORIGIN_ALONE, "csrf_cross_site_request"],
        ["a client that says nothing of where it came from", {}, "csrf_token_mismatch"],
    ])("from %s stores no row in the sessions table, and is answered with no cookie and no token", async (_origin, originHeaders, refusalCode) =>
    {
        const refused = await writeNoteAs(null, originHeaders);

        expect([refused.status, SessionLiveApp.errorCodeOf(refused)]).toEqual([403, refusalCode]);
        expect(refused.setCookies).toEqual([]);
        expect(refused.headers.get(CsrfTokenNames.HEADER_NAME)).toBeNull();
        expect(await storedSessionCount()).toBe(0);
    });

    liveTest("from the application's own page stores one row, holding only the token its answer carries, so the write sent again with that token passes", async () =>
    {
        const refused = await writeNoteAs(null, OWN_PAGE);
        const storedAfterRefusal = await storedSessions();
        const sentAgain = await writeNoteAs(cookieSetBy(refused), { ...OWN_PAGE, [CsrfTokenNames.HEADER_NAME]: tokenCarriedBy(refused) });

        expect([refused.status, SessionLiveApp.errorCodeOf(refused)]).toEqual([403, "csrf_token_mismatch"]);
        expect(storedAfterRefusal).toHaveLength(1);
        expect(Object.keys(storedAfterRefusal[0]?.["payload"] as Readonly<Record<string, unknown>>)).toEqual([CSRF_TOKEN_KEY]);
        expect(CsrfTokenMask.reveal(tokenCarriedBy(refused))).toBe((storedAfterRefusal[0]?.["payload"] as Readonly<Record<string, unknown>>)[CSRF_TOKEN_KEY] as string);
        expect(sentAgain.status).toBe(200);
        expect(await storedSessionCount()).toBe(1);
    });
});

describe("a read from another site", () =>
{
    liveTest.each([
        ["the token route", "/c/csrf-token", 204],
        ["a route that reads the session", "/c/note", 200],
    ])("of %s, with the session's cookie, is answered without the token the session holds", async (_route, path, answeredStatus) =>
    {
        const visitor = await visitorWithNote(KEPT_NOTE);

        const crossSiteRead = await send("GET", path, { cookie: visitor.cookie, headers: ANOTHER_SITE });

        expect(crossSiteRead.status).toBe(answeredStatus);
        expect(crossSiteRead.headers.get(CsrfTokenNames.HEADER_NAME)).toBeNull();
    });

    liveTest.each([
        ["the token route", "/c/csrf-token"],
        ["a route that reads the session", "/c/note"],
    ])("of %s, from an origin the CORS policy does not list, is given no permission to read the answer", async (_route, path) =>
    {
        const visitor = await visitorWithNote(KEPT_NOTE);

        const crossSiteRead = await send("GET", path, { cookie: visitor.cookie, headers: ANOTHER_SITE });

        expect(crossSiteRead.headers.get("Access-Control-Allow-Origin")).toBeNull();
        expect(crossSiteRead.headers.get("Access-Control-Allow-Credentials")).toBeNull();
    });

    liveTest("of the token route, from the front end the CORS policy lets read with credentials, is still shown no token, and the token's header is not among the headers it may read", async () =>
    {
        const visitor = await visitorWithNote(KEPT_NOTE);

        const frontEndRead = await send("GET", "/c/csrf-token", {
            cookie: visitor.cookie,
            headers: { "Sec-Fetch-Site": "cross-site", "Origin": SessionLiveApp.FRONT_END_ORIGIN },
        });

        expect(frontEndRead.headers.get("Access-Control-Allow-Origin")).toBe(SessionLiveApp.FRONT_END_ORIGIN);
        expect(frontEndRead.headers.get(CsrfTokenNames.HEADER_NAME)).toBeNull();
        expect((frontEndRead.headers.get("Access-Control-Expose-Headers") ?? "").toLowerCase()).not.toContain("x-csrf-token");
    });
});

describe("the methods a write can be reached by", () =>
{
    liveTest("a route registered for POST alone answers a GET with a 405 and runs nothing, so following a link from another site cannot reach a write the CSRF check guards", async () =>
    {
        const visitor = await visitorWithNote(KEPT_NOTE);

        const linkFollowed = await send("GET", "/c/clear", { cookie: visitor.cookie, headers: ANOTHER_SITE });

        expect(linkFollowed.status).toBe(405);
        expect(await noteTheSessionHolds(visitor.cookie)).toBe(KEPT_NOTE);
    });

    liveTest("with method spoofing on, a GET that names POST or DELETE in _method is still handled as a GET and changes nothing, while a POST from the application's own page that names DELETE does reach the DELETE route", async () =>
    {
        const visitor = await visitorWithNote(KEPT_NOTE);

        const readNamingDelete = await send("GET", "/c/note?_method=DELETE", { cookie: visitor.cookie, headers: ANOTHER_SITE });
        const clearNamingPost = await send("GET", "/c/clear?_method=POST", { cookie: visitor.cookie, headers: ANOTHER_SITE });

        expect([readNamingDelete.status, JSON.parse(readNamingDelete.body)]).toEqual([200, { note: KEPT_NOTE }]);
        expect(clearNamingPost.status).toBe(405);
        expect(await noteTheSessionHolds(visitor.cookie)).toBe(KEPT_NOTE);

        // The app honours _method: the same DELETE, named by a POST from
        // the application's own page with the token, removes the note.
        const deleteNamedByPost = await send("POST", "/c/note?_method=DELETE", {
            cookie: visitor.cookie,
            headers: { ...OWN_PAGE, [CsrfTokenNames.HEADER_NAME]: visitor.token },
        });

        expect([deleteNamedByPost.status, JSON.parse(deleteNamedByPost.body)]).toEqual([200, { note: null }]);
        expect(await noteTheSessionHolds(visitor.cookie)).toBeNull();
    });
});

describe("the token route and writes started at once", () =>
{
    liveTest("the browser client on a page with no token asks the token route once for writes it starts at once, so the sessions table holds one session and every write passes on its first try", async () =>
    {
        const browser = new CookieKeepingFetch();
        const client = new VoltisClient({
            page: new FakeClientPage({ origin: new URL(app().serverUrl).origin }),
            csrfTokenPath: "/c/csrf-token",
            fetch: browser.fetch,
        });

        const startWrite = (writeNumber: number) => client.post("/c/note", { note: `write ${writeNumber}` });

        const writes = await Promise.allSettled(WRITES_STARTED_AT_ONCE.map(startWrite));

        expect(writes.map((write) => write.status === "fulfilled" && write.value.ok)).toEqual(WRITES_STARTED_AT_ONCE.map(() => true));
        expect(browser.requestsTo("/c/csrf-token").map((sent) => [sent.method, sent.status])).toEqual([["GET", 204]]);
        expect(browser.requests.filter((sent) => sent.method === "POST").map((sent) => sent.status)).toEqual(WRITES_STARTED_AT_ONCE.map(() => 200));
        expect(await storedSessionCount()).toBe(1);
    });
});
