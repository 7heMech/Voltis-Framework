import { describe, expect, test } from "bun:test";

import { Cookie } from "#voltis/modules/Http/Cookies/Cookie";
import { SessionSchema } from "#voltis/modules/Session/SessionSchema";
import { SessionBrowser } from "#voltis/modules/Testing/Internal/Session/SessionBrowser";
import { SessionKernelHarness } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "#voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * `SessionBrowser` holds the session cookie for a session's integration
 * tests as a browser would. A case that follows a visitor across requests
 * relies on it holding exactly the cookie the server last set: a new ID
 * in place of the old one, nothing once the cookie is expired, and the
 * same cookie when a response sets only others.
 */

const VisitSession = SessionSchema.define("visit", { count: SessionSchema.value<number>() });

/** A harness with routes that write the session, rotate its ID, invalidate it, and set an unrelated cookie. */
function harnessWithVisitRoutes(): SessionKernelHarness
{
    const harness = SessionKernelHarness.create();

    harness.route("POST", "/write", (context) =>
    {
        context.session.put(VisitSession.count, 1);

        return context.response.empty();
    });
    harness.route("POST", "/rotate", (context) =>
    {
        context.session.regenerate();

        return context.response.empty();
    });
    harness.route("POST", "/sign-out", (context) =>
    {
        context.session.invalidate();

        return context.response.empty();
    });
    harness.route("POST", "/theme", (context) =>
    {
        context.response.cookie(Cookie.create("theme", "dark"));

        return context.response.empty();
    });

    return harness;
}

describe("SessionBrowser", () =>
{
    SessionTestWiring.installIsolation();

    test("a new browser holds no cookie, so its first request sends none", async () =>
    {
        const harness = harnessWithVisitRoutes();
        const browser = harness.browser();
        const sent = await browser.send("/write", { method: "POST" });

        expect(sent.context.request.header("Cookie")).toBeNull();
        expect(browser.cookieHeader).not.toBeNull();
    });

    test("a new ID's cookie replaces the one it held", async () =>
    {
        const harness = harnessWithVisitRoutes();
        const browser = harness.browser();

        await browser.send("/write", { method: "POST" });

        const before = browser.cookieHeader;

        await browser.send("/rotate", { method: "POST" });

        expect(browser.cookieHeader).not.toBeNull();
        expect(browser.cookieHeader).not.toBe(before);
    });

    test("the cookie a response expires is dropped", async () =>
    {
        const harness = harnessWithVisitRoutes();
        const browser = harness.browser();

        await browser.send("/write", { method: "POST" });
        await browser.send("/sign-out", { method: "POST" });

        expect(browser.cookieHeader).toBeNull();
    });

    test("a response that sets only another cookie leaves the session cookie it holds as it was", async () =>
    {
        const harness = harnessWithVisitRoutes();
        const browser = harness.browser();

        await browser.send("/write", { method: "POST" });

        const before = browser.cookieHeader;
        const sent = await browser.send("/theme", { method: "POST" });

        expect(sent.setCookies.some((setCookie) => setCookie.startsWith("theme="))).toBe(true);
        expect(browser.cookieHeader).toBe(before);
    });

    test("submitForm() posts the fields URL-encoded, asking for a page, from the referring page, and leaves a redirect unfollowed", async () =>
    {
        const harness = SessionKernelHarness.create();
        const seen: { contentType: string | null; accept: string | null; referer: string | null; body: string }[] = [];

        harness.route("POST", "/subscribe", async (context) =>
        {
            seen.push({
                contentType: context.request.header("Content-Type") ?? null,
                accept: context.request.header("Accept") ?? null,
                referer: context.request.header("Referer") ?? null,
                body: await context.request.text(),
            });

            return context.redirect.to("/thanks", 303);
        });

        const sent = await harness.browser().submitForm("/subscribe", { email: "a@b.test", name: "Ada Lovelace" }, { refererPath: "/subscribe" });

        expect(sent.response.status).toBe(303);
        expect(seen).toEqual([{
            contentType: "application/x-www-form-urlencoded",
            accept: SessionBrowser.BROWSER_PAGE_ACCEPT,
            referer: "http://app.test/subscribe",
            body: "email=a%40b.test&name=Ada+Lovelace",
        }]);
    });

    test("followRedirect() asks for the page the redirect names, with the session cookie the browser holds", async () =>
    {
        const harness = harnessWithVisitRoutes();
        const pagesSeen: { path: string; count: number | null }[] = [];

        harness.route("GET", "/thanks", (context) =>
        {
            pagesSeen.push({ path: context.request.path, count: context.session.get(VisitSession.count) ?? null });

            return context.response.text("thanks");
        });
        harness.route("POST", "/done", (context) =>
        {
            context.session.put(VisitSession.count, 4);

            return context.redirect.to("/thanks?from=form", 303);
        });

        const browser = harness.browser();
        const page = await browser.followRedirect(await browser.send("/done", { method: "POST" }));

        expect(await page.response.text()).toBe("thanks");
        expect(pagesSeen).toEqual([{ path: "/thanks", count: 4 }]);
    });

    test("followRedirect() refuses an answer that is not a redirect, and a redirect to another origin", async () =>
    {
        const harness = harnessWithVisitRoutes();

        harness.route("POST", "/away", (context) => context.redirect.away("https://elsewhere.test/"));

        const browser = harness.browser();

        await expect(browser.followRedirect(await browser.send("/write", { method: "POST" }))).rejects.toThrow("which is not a redirect");
        await expect(browser.followRedirect(await browser.send("/away", { method: "POST" }))).rejects.toThrow("to another origin");
    });
});
