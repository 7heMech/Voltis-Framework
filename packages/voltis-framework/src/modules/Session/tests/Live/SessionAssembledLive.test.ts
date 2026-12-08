import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { SessionManager } from "@voltis/modules/Session/SessionManager";
import type { Application } from "@voltis/modules/System/Application";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { FixtureComposer } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { SessionLiveApp } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";
import type { SessionLiveAnswer, SessionLiveRequest } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

// A real app's sessions, end to end: a booted app served on a socket,
// its sessions in Postgres, driven with fetch as a browser would. Every
// tier below proves its own part; this file proves they are wired
// together: the cookie a browser holds, signing in that leaves the old ID
// worthless, a revocation that ends a session even mid-request, the cache
// headers a CDN would see, and a credentialed front end on another origin.
//
// The app is booted once for the file and its table emptied before each
// case: booting costs a pool and a table install, and no case changes
// anything but the table's rows.
//
// Runs only under the open gate (`bun run test:session:live`); under
// `test:all` every case skips and the hooks return before any socket.

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "session_assembled" });

const CHROME_ON_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const SAFARI_ON_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

let application: Application | null = null;

function app(): Application
{
    if (application === null)
    {
        throw new Error("The session live app was not served.");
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

/** The visits the session behind `cookie` reads, through GET /s/read. */
async function visitsWith(cookie: string | null): Promise<unknown>
{
    return (JSON.parse((await send("GET", "/s/read", { cookie: cookie })).body) as { readonly visits: unknown }).visits;
}

/** Signs a new browser in as `userId`, with `userAgent`, and answers its cookie. */
async function signedInAs(userId: number, userAgent: string = CHROME_ON_MAC): Promise<string>
{
    return cookieSetBy(await send("POST", "/s/sign-in", { headers: { "X-User-Id": String(userId), "User-Agent": userAgent } }));
}

/** Every stored session, as the server holds it, read through the admin connection. */
async function storedSessions(): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return (await harness.adminExecute(`select id, user_id, payload from "${harness.schemaName}"."sessions" order by created_at, id`)).rows;
}

async function sessionManager(): Promise<SessionManager>
{
    return await app().container.resolve(SessionManager);
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    application = await SessionLiveApp.serve(harness, "voltis-live-session-assembled");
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

describe("a browser's session over a real socket", () =>
{
    liveTest("the first write sets an HttpOnly session cookie on a response no cache may store, and the browser reads its session back with it", async () =>
    {
        const written = await send("POST", "/s/write");
        const cookie = cookieSetBy(written);
        const read = await send("GET", "/s/read", { cookie: cookie });
        const setCookie = written.setCookies.find((value) => value.startsWith("user_session=")) ?? "";

        expect(written.headers.get("Cache-Control")).toBe("private, no-store");
        expect(setCookie.toLowerCase()).toContain("httponly");
        expect(setCookie.toLowerCase()).toContain("samesite=lax");
        expect(JSON.parse(read.body)).toEqual({ visits: 1 });
        expect(read.setCookies).toEqual([]);
        expect(read.headers.get("Cache-Control")).toBe("private, no-cache");
        expect(read.headers.get("Vary")).toContain("Cookie");
    });

    liveTest("a visitor who only reads gets no cookie and no stored session", async () =>
    {
        const read = await send("GET", "/s/read");

        expect(JSON.parse(read.body)).toEqual({ visits: null });
        expect(read.setCookies).toEqual([]);
        expect(await storedSessions()).toEqual([]);
    });

    liveTest("signing in rotates the ID: the cookie held before neither loads the signed-in session nor writes into it", async () =>
    {
        const guestCookie = cookieSetBy(await send("POST", "/s/write"));
        const signedInCookie = cookieSetBy(await send("POST", "/s/sign-in", { cookie: guestCookie, headers: { "X-User-Id": "42" } }));
        const writtenWithOldCookie = await send("POST", "/s/write", { cookie: guestCookie });
        const sessions = await storedSessions();

        expect(signedInCookie).not.toBe(guestCookie);
        expect(await visitsWith(signedInCookie)).toBe(1);
        expect(await visitsWith(guestCookie)).toBeNull();
        expect(SessionLiveApp.sessionCookieOf(writtenWithOldCookie)).not.toBeNull();
        expect(sessions.map((row) => [row["user_id"], (row["payload"] as Record<string, unknown>)["probe.visits"]])).toEqual([["42", 1], [null, 1]]);
    });

    liveTest("a session revoked through the manager stops working on its next request", async () =>
    {
        const cookie = await signedInAs(7);

        await send("POST", "/s/write", { cookie: cookie });
        expect(await (await sessionManager()).revokeAllForUser(7)).toBe(1);

        expect(await visitsWith(cookie)).toBeNull();
        expect(await storedSessions()).toEqual([]);
    });

    liveTest("a session revoked while a request of it is running is never stored again by that request, which sends no cookie", async () =>
    {
        const cookie = await signedInAs(8);
        const slowWrite = send("POST", "/s/slow-write", { cookie: cookie });

        await Bun.sleep(150);
        expect(await (await sessionManager()).revokeAllForUser(8)).toBe(1);

        const answered = await slowWrite;

        expect(answered.status).toBe(200);
        expect(SessionLiveApp.sessionCookieOf(answered)).toBeNull();
        expect(await storedSessions()).toEqual([]);
    });
});

describe("the cache headers a CDN would see", () =>
{
    liveTest("a response with no Cache-Control of its own leaves as private, no-cache", async () =>
    {
        const answered = await send("GET", "/plain");

        expect(answered.headers.get("Cache-Control")).toBe("private, no-cache");
        expect(answered.headers.get("Vary") ?? "").not.toContain("Cookie");
    });

    liveTest("a response declared public that sets the session cookie leaves as private, no-store, with every CDN header removed", async () =>
    {
        const answered = await send("GET", "/s/public-with-write");

        expect(answered.headers.get("Cache-Control")).toBe("private, no-store");
        expect(answered.headers.get("CDN-Cache-Control")).toBeNull();
        expect(answered.headers.get("Surrogate-Control")).toBeNull();
        expect(SessionLiveApp.sessionCookieOf(answered)).not.toBeNull();
    });

    liveTest("a response declared public that read the session is narrowed to private, its CDN header removed, and varies on Cookie", async () =>
    {
        const cookie = cookieSetBy(await send("POST", "/s/write"));
        const answered = await send("GET", "/s/public-read", { cookie: cookie });
        const cacheControl = answered.headers.get("Cache-Control") ?? "";

        expect(cacheControl.startsWith("private")).toBe(true);
        expect(cacheControl).not.toContain("public");
        expect(answered.headers.get("CDN-Cache-Control")).toBeNull();
        expect(answered.headers.get("Vary")).toContain("Cookie");
    });
});

describe("a credentialed front end on another origin", () =>
{
    const FROM_FRONT_END = { Origin: SessionLiveApp.FRONT_END_ORIGIN };

    liveTest("it writes the session and reads it back, with the CORS headers that let the page read each answer", async () =>
    {
        const written = await send("POST", "/s/write", { headers: FROM_FRONT_END });
        const read = await send("GET", "/s/read", { cookie: cookieSetBy(written), headers: FROM_FRONT_END });

        for (const answered of [written, read])
        {
            expect(answered.headers.get("Access-Control-Allow-Origin")).toBe(SessionLiveApp.FRONT_END_ORIGIN);
            expect(answered.headers.get("Access-Control-Allow-Credentials")).toBe("true");
        }

        expect(JSON.parse(read.body)).toEqual({ visits: 1 });
    });

    liveTest("an error after a write still saves the session, and the 500 keeps its CORS headers", async () =>
    {
        const cookie = cookieSetBy(await send("POST", "/s/write"));
        const failed = await send("GET", "/s/throw-after-write", { cookie: cookie, headers: FROM_FRONT_END });

        expect(failed.status).toBe(500);
        expect(failed.headers.get("Access-Control-Allow-Origin")).toBe(SessionLiveApp.FRONT_END_ORIGIN);
        expect(failed.headers.get("Access-Control-Allow-Credentials")).toBe("true");
        expect(await visitsWith(cookie)).toBe(41);
    });
});

describe("devices and the lock", () =>
{
    liveTest("a user's device list reads each session's browser, and revoking another user's session id through it revokes nothing", async () =>
    {
        await signedInAs(42, CHROME_ON_MAC);

        const otherUsersCookie = await signedInAs(43, SAFARI_ON_IPHONE);

        await send("POST", "/s/write", { cookie: otherUsersCookie });

        const manager = await sessionManager();
        const [ownDevice] = await manager.listForUser(42);
        const [otherUsersSession] = await manager.listForUser(43);

        expect([ownDevice?.device?.browserName, ownDevice?.device?.operatingSystemName]).toEqual(["Chrome", "macOS"]);
        expect(await manager.revokeForUser(42, otherUsersSession?.id ?? "")).toEqual({ outcome: "not-found" });
        expect(await visitsWith(otherUsersCookie)).toBe(1);
    });

    liveTest("two requests of one session on a locked route take turns, so both increments stand; without the lock one is lost", async () =>
    {
        const lockedCookie = cookieSetBy(await send("POST", "/s/write"));
        const unlockedCookie = cookieSetBy(await send("POST", "/s/write"));

        await Promise.all([
            send("POST", "/s/locked-increment", { cookie: lockedCookie }),
            send("POST", "/s/locked-increment", { cookie: lockedCookie }),
        ]);
        await Promise.all([
            send("POST", "/s/unlocked-increment", { cookie: unlockedCookie }),
            send("POST", "/s/unlocked-increment", { cookie: unlockedCookie }),
        ]);

        expect(await visitsWith(lockedCookie)).toBe(3);
        expect(await visitsWith(unlockedCookie)).toBe(2);
    });
});
