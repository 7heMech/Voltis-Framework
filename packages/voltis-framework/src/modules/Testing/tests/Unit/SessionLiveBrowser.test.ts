import { afterEach, describe, expect, test } from "bun:test";

import type { Application } from "#voltis/modules/System/Application";
import { SessionLiveBrowser } from "#voltis/modules/Testing/Internal/Session/SessionLiveBrowser";

/**
 * The session live tier carries a session across requests through this
 * browser. It is tested here against a small Bun server standing in for
 * the app, with no database: a browser that kept the wrong cookie, kept
 * an expired one, or followed a redirect by itself would let a live case
 * about the form's redirect back pass without the session at all.
 */
type SeenRequest = { readonly method: string; readonly path: string; readonly cookie: string | null; readonly body: string };

let stubServer: ReturnType<typeof Bun.serve> | null = null;

function serveStub(answer: (request: Request, seen: SeenRequest) => Response): { readonly application: Application; readonly seen: SeenRequest[] }
{
    const seen: SeenRequest[] = [];

    stubServer = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async function (request: Request): Promise<Response>
        {
            const seenRequest = {
                method: request.method,
                path: new URL(request.url).pathname,
                cookie: request.headers.get("Cookie"),
                body: await request.text(),
            };

            seen.push(seenRequest);

            return answer(request, seenRequest);
        },
    });

    return { application: { serverUrl: `http://127.0.0.1:${stubServer.port}` } as unknown as Application, seen: seen };
}

describe("SessionLiveBrowser", () =>
{
    afterEach(async () =>
    {
        await stubServer?.stop(true);
        stubServer = null;
    });

    test("it keeps the session cookie an answer sets, sends it next time, and ignores other cookies", async () =>
    {
        const { application, seen } = serveStub(() => new Response("ok", {
            headers: [["Set-Cookie", "theme=dark; Path=/"], ["Set-Cookie", "user_session=abc; Path=/; HttpOnly"]],
        }));
        const browser = new SessionLiveBrowser(application);

        await browser.visit("/one");
        await browser.visit("/two");

        expect(browser.cookie).toBe("user_session=abc");
        expect(seen.map((request) => request.cookie)).toEqual([null, "user_session=abc"]);
    });

    test("an answer that expires the session cookie drops it", async () =>
    {
        let expire = false;
        const { application } = serveStub(() => new Response("ok", {
            headers: { "Set-Cookie": expire ? "user_session=; Path=/; Max-Age=0" : "user_session=abc; Path=/" },
        }));
        const browser = new SessionLiveBrowser(application);

        await browser.visit("/");
        expire = true;
        await browser.visit("/");

        expect(browser.cookie).toBeNull();
    });

    test("submitForm() posts the fields URL-encoded, as a browser's page request from the referring page", async () =>
    {
        const headersSeen: Headers[] = [];
        const { application, seen } = serveStub((request) =>
        {
            headersSeen.push(request.headers);

            return new Response(null, { status: 303, headers: { "Location": "/subscribe" } });
        });

        const answer = await new SessionLiveBrowser(application).submitForm("/subscribe", { email: "a@b.test", name: "Ada Lovelace" }, { refererPath: "/subscribe" });

        expect(answer.status).toBe(303);
        expect(seen[0]?.method).toBe("POST");
        expect(seen[0]?.body).toBe("email=a%40b.test&name=Ada+Lovelace");
        expect(headersSeen[0]?.get("Content-Type")).toBe("application/x-www-form-urlencoded");
        expect(headersSeen[0]?.get("Accept")).toBe(SessionLiveBrowser.BROWSER_PAGE_ACCEPT);
        expect(headersSeen[0]?.get("Referer")).toBe(`${application.serverUrl}/subscribe`);
    });

    test("a redirect is not followed by itself; followRedirect() visits the path its Location names", async () =>
    {
        const { application, seen } = serveStub((request) => new URL(request.url).pathname === "/form"
            ? new Response(null, { status: 303, headers: { "Location": "https://elsewhere.test/back?x=1" } })
            : new Response("page"));
        const browser = new SessionLiveBrowser(application);

        const redirect = await browser.send("POST", "/form");
        const page = await browser.followRedirect(redirect);

        expect(redirect.status).toBe(303);
        expect(page.body).toBe("page");
        expect(seen.map((request) => request.path)).toEqual(["/form", "/back"]);
    });

    test("followRedirect() refuses an answer that is not a redirect", async () =>
    {
        const { application } = serveStub(() => new Response("page"));
        const browser = new SessionLiveBrowser(application);

        await expect(browser.followRedirect(await browser.visit("/"))).rejects.toThrow("which is not a redirect");
    });

    test("given a server's address and its cookie's name, it talks to that server and keeps that cookie, as for a built app run as a process", async () =>
    {
        const { application, seen } = serveStub(() => new Response("ok", {
            headers: [["Set-Cookie", "user_session=ignored; Path=/"], ["Set-Cookie", "kit_session=xyz; Path=/; HttpOnly"]],
        }));
        const browser = new SessionLiveBrowser({ baseUrl: application.serverUrl, cookieName: "kit_session" });

        await browser.visit("/one");
        await browser.visit("/two");

        expect(browser.baseUrl).toBe(application.serverUrl);
        expect(browser.cookie).toBe("kit_session=xyz");
        expect(seen.map((request) => request.cookie)).toEqual([null, "kit_session=xyz"]);
    });
});
