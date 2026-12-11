import { afterEach, describe, expect, test } from "bun:test";

import { CookieKeepingFetch } from "#voltis/modules/Testing/Internal/Client/CookieKeepingFetch";

/**
 * The live suites that drive `VoltisClient` keep the session's cookie
 * through this browser, as a real browser would. It is tested here
 * against small Bun servers standing in for the app: a browser that
 * kept an expired cookie, dropped one it should keep, left out the
 * `Sec-Fetch-Site` header a browser adds, or recorded the wrong
 * requests would let a live case pass without the session or the CSRF
 * check it claims to drive.
 */

/** One request a stub server saw, as a case reads it back. */
type SeenRequest = { readonly path: string; readonly cookie: string | null; readonly fetchSite: string | null };

const stubServers: ReturnType<typeof Bun.serve>[] = [];

/** Serves `answer` for every request on a port of the OS's choice, recording what each request carried. */
function serveStub(answer: (request: Request) => Response): { readonly baseUrl: string; readonly seen: SeenRequest[] }
{
    const seen: SeenRequest[] = [];
    const stubServer = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: function (request: Request): Response
        {
            seen.push({
                path: `${new URL(request.url).pathname}${new URL(request.url).search}`,
                cookie: request.headers.get("Cookie"),
                fetchSite: request.headers.get("Sec-Fetch-Site"),
            });

            return answer(request);
        },
    });

    stubServers.push(stubServer);

    return { baseUrl: `http://127.0.0.1:${stubServer.port}`, seen: seen };
}

describe("CookieKeepingFetch", () =>
{
    afterEach(async () =>
    {
        for (const stubServer of stubServers.splice(0))
        {
            await stubServer.stop(true);
        }
    });

    test("it keeps every cookie an answer sets, by name, and sends them all with the next request", async () =>
    {
        const { baseUrl, seen } = serveStub(() => new Response("ok", {
            headers: [["Set-Cookie", "user_session=abc; Path=/; HttpOnly; SameSite=Lax"], ["Set-Cookie", "theme=dark; Path=/"]],
        }));
        const browser = new CookieKeepingFetch();

        await browser.fetch(`${baseUrl}/one`, {});
        await browser.fetch(`${baseUrl}/two`, {});

        expect(seen.map((request) => request.cookie)).toEqual([null, "user_session=abc; theme=dark"]);
        expect(browser.cookieHeader).toBe("user_session=abc; theme=dark");
        expect(browser.cookieNamed("user_session")).toBe("abc");
    });

    test("a cookie set again takes its new value", async () =>
    {
        let sessionValue = "first";
        const { baseUrl } = serveStub(() => new Response("ok", { headers: { "Set-Cookie": `user_session=${sessionValue}; Path=/` } }));
        const browser = new CookieKeepingFetch();

        await browser.fetch(`${baseUrl}/`, {});
        sessionValue = "second";
        await browser.fetch(`${baseUrl}/`, {});

        expect(browser.cookieNamed("user_session")).toBe("second");
    });

    test.each([
        ["a Max-Age of 0", "user_session=gone; Path=/; Max-Age=0"],
        ["a negative Max-Age", "user_session=gone; Path=/; Max-Age=-1"],
        ["an Expires already past", "user_session=gone; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT"],
        ["an empty value", "user_session=; Path=/"],
    ])("an answer that expires a cookie with %s drops it, and the next request sends none", async (_expiry, expiringCookie) =>
    {
        let expire = false;
        const { baseUrl, seen } = serveStub(() => new Response("ok", {
            headers: { "Set-Cookie": expire ? expiringCookie : "user_session=abc; Path=/" },
        }));
        const browser = new CookieKeepingFetch();

        await browser.fetch(`${baseUrl}/`, {});
        expire = true;
        await browser.fetch(`${baseUrl}/`, {});
        await browser.fetch(`${baseUrl}/`, {});

        expect(browser.cookieNamed("user_session")).toBeNull();
        expect(seen.map((request) => request.cookie)).toEqual([null, "user_session=abc", null]);
    });

    test("a cookie whose Expires is still ahead is kept", async () =>
    {
        const { baseUrl } = serveStub(() => new Response("ok", {
            headers: { "Set-Cookie": "user_session=abc; Path=/; Expires=Fri, 01 Jan 2100 00:00:00 GMT" },
        }));
        const browser = new CookieKeepingFetch();

        await browser.fetch(`${baseUrl}/`, {});

        expect(browser.cookieNamed("user_session")).toBe("abc");
    });

    test("every request says it came from the page's own origin, as a browser does, unless the caller sent the header itself", async () =>
    {
        const { baseUrl, seen } = serveStub(() => new Response("ok"));
        const browser = new CookieKeepingFetch();

        await browser.fetch(`${baseUrl}/own`, { headers: { "Accept": "application/json" } });
        await browser.fetch(`${baseUrl}/other`, { headers: { "Sec-Fetch-Site": "cross-site" } });

        expect(seen.map((request) => request.fetchSite)).toEqual(["same-origin", "cross-site"]);
    });

    test("the cookies go to another server on the same host too, as two tabs of one browser send them to two processes of one app", async () =>
    {
        const first = serveStub(() => new Response("ok", { headers: { "Set-Cookie": "user_session=abc; Path=/" } }));
        const second = serveStub(() => new Response("ok"));
        const browser = new CookieKeepingFetch();

        await browser.fetch(`${first.baseUrl}/`, {});
        await browser.fetch(`${second.baseUrl}/`, {});

        expect(second.seen.map((request) => request.cookie)).toEqual(["user_session=abc"]);
    });

    test("every request is recorded with its method, its path and query, its status and the request id its answer named", async () =>
    {
        const { baseUrl } = serveStub((request) => new Response("ok", {
            status: request.method === "POST" ? 201 : 200,
            headers: request.method === "POST" ? { "X-Request-Id": "request-7" } : {},
        }));
        const browser = new CookieKeepingFetch();

        await browser.fetch(`${baseUrl}/things?page=2`, {});
        await browser.fetch(`${baseUrl}/things`, { method: "post", body: "{}" });

        expect(browser.requests).toEqual([
            { method: "GET", path: "/things?page=2", status: 200, requestId: null },
            { method: "POST", path: "/things", status: 201, requestId: "request-7" },
        ]);
        expect(browser.requestsTo("/things")).toEqual([{ method: "POST", path: "/things", status: 201, requestId: "request-7" }]);
    });

    test("two browsers share no cookies", async () =>
    {
        const { baseUrl } = serveStub(() => new Response("ok", { headers: { "Set-Cookie": "user_session=abc; Path=/" } }));
        const firstBrowser = new CookieKeepingFetch();
        const secondBrowser = new CookieKeepingFetch();

        await firstBrowser.fetch(`${baseUrl}/`, {});

        expect(secondBrowser.cookieHeader).toBeNull();
    });
});
