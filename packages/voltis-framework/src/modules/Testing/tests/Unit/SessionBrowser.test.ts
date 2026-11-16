import { describe, expect, test } from "bun:test";

import { Cookie } from "@voltis/modules/Http/Cookies/Cookie";
import { SessionSchema } from "@voltis/modules/Session/SessionSchema";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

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
});
