import { describe, expect, test } from "bun:test";

import { Cookie } from "@voltis/modules/Http/Cookies/Cookie";
import type { CorsConfig } from "@voltis/modules/Http/Cors/Types/CorsConfig";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import { SessionSchema } from "@voltis/modules/Session/SessionSchema";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * A front end on the same site as the API calls it cross-origin with
 * `credentials: "include"`, and the session must work for it: the
 * session cookie set and sent back, the CORS headers present so the
 * browser lets the page read the answer, and both kept on every error
 * path, or the page sees an opaque failure instead of the status it
 * could act on.
 */

const FRONT_END = "https://front.example.test";

const CartSession = SessionSchema.define("cart", { coupon: SessionSchema.value<string>() });

/** The session routes a front end calls: one that writes, one that reads. */
function harnessWithCors(cors: CorsConfig): SessionKernelHarness
{
    const harness = SessionKernelHarness.create({ cors: cors });

    harness.route("POST", "/cart/coupon", (context) =>
    {
        context.session.put(CartSession.coupon, "SPRING");

        return context.response.json({ ok: true });
    });
    harness.route("GET", "/cart", (context) => context.response.json({ coupon: context.session.get(CartSession.coupon) ?? null }));

    return harness;
}

/** The names a `Vary` header lists, in order. */
function varyNames(headerValue: string | null): readonly string[]
{
    return (headerValue ?? "").split(",").map((name) => name.trim()).filter((name) => name !== "");
}

const CREDENTIALED: CorsConfig = { origins: [FRONT_END], methods: "*", headers: "*", credentials: true };

describe("CORS with sessions", () =>
{
    SessionTestWiring.installIsolation();

    test("a credentialed cross-origin request writes the session and reads it back on the next request", async () =>
    {
        const browser = harnessWithCors(CREDENTIALED).browser();
        const written = await browser.send("/cart/coupon", { method: "POST", headers: { Origin: FRONT_END, Accept: "application/json" } });
        const read = await browser.send("/cart", { headers: { Origin: FRONT_END, Accept: "application/json" } });

        expect(written.sessionSetCookie).not.toBeNull();
        expect(written.response.headers.get("Access-Control-Allow-Origin")).toBe(FRONT_END);
        expect(written.response.headers.get("Access-Control-Allow-Credentials")).toBe("true");
        expect(await read.response.json()).toEqual({ coupon: "SPRING" });
        expect(read.response.headers.get("Access-Control-Allow-Origin")).toBe(FRONT_END);
    });

    test("Vary lists Origin and Cookie once each, whether the handler added Cookie first or the session did", async () =>
    {
        const harness = harnessWithCors(CREDENTIALED);

        harness.route("GET", "/cart/varied", (context) =>
        {
            context.response.vary("Cookie");
            context.session.get(CartSession.coupon);

            return context.response.json({ ok: true });
        });

        for (const path of ["/cart", "/cart/varied"])
        {
            const sent = await harness.send(path, { headers: { Origin: FRONT_END, Accept: "application/json" } });
            const names = varyNames(sent.response.headers.get("Vary"));

            expect([path, names.filter((name) => name === "Origin").length, names.filter((name) => name === "Cookie").length]).toEqual([path, 1, 1]);
        }
    });

    test("with credentials off, no credentials header is sent, and the session still works for a same-site caller", async () =>
    {
        const browser = harnessWithCors({ origins: [FRONT_END], methods: "*", headers: "*" }).browser();
        const written = await browser.send("/cart/coupon", { method: "POST", headers: { Origin: FRONT_END, Accept: "application/json" } });

        expect(written.response.headers.get("Access-Control-Allow-Origin")).toBe(FRONT_END);
        expect(written.response.headers.has("Access-Control-Allow-Credentials")).toBe(false);
        expect(written.sessionSetCookie).not.toBeNull();
    });

    test("a disallowed origin gets no CORS headers, and the session behaves as it would for a same-origin request", async () =>
    {
        const browser = harnessWithCors(CREDENTIALED).browser();
        const written = await browser.send("/cart/coupon", { method: "POST", headers: { Origin: "https://evil.example.test", Accept: "application/json" } });

        expect(written.response.headers.has("Access-Control-Allow-Origin")).toBe(false);
        expect(written.response.headers.has("Access-Control-Allow-Credentials")).toBe(false);
        expect(written.sessionSetCookie).not.toBeNull();
    });

    test("a preflight to a session route starts no session, runs no query and sets no cookie, even when the browser sends its cookie", async () =>
    {
        const harness = harnessWithCors(CREDENTIALED);
        const seeded = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });

        harness.wiring.driver.clearCalls();

        const preflight = await harness.send("/cart/coupon", {
            method: "OPTIONS",
            cookieHeader: seeded.cookieHeader,
            headers: { Origin: FRONT_END, "Access-Control-Request-Method": "POST" },
        });

        expect(preflight.response.status).toBe(204);
        expect(preflight.setCookies).toEqual([]);
        expect(harness.wiring.driver.calls).toEqual([]);
        expect(() => preflight.context.session).toThrow();
    });
});

describe("CORS with sessions — the error paths keep the CORS headers", () =>
{
    SessionTestWiring.installIsolation();

    test("a failed session save's 500 carries them", async () =>
    {
        const harness = harnessWithCors(CREDENTIALED);

        harness.wiring.driver.failNext("create", new Error("the store is down"));

        const sent = await harness.send("/cart/coupon", { method: "POST", headers: { Origin: FRONT_END, Accept: "application/json" } });

        expect(sent.response.status).toBe(500);
        expect(sent.response.headers.get("Access-Control-Allow-Origin")).toBe(FRONT_END);
        expect(sent.response.headers.get("Access-Control-Allow-Credentials")).toBe("true");
    });

    test("a cookie flush failure's 500 carries them, and the session's cookie, resent, carries the save that stood", async () =>
    {
        const harness = harnessWithCors(CREDENTIALED);

        harness.route("POST", "/cart/broken-cookie", (context) =>
        {
            context.session.put(CartSession.coupon, "SPRING");

            return context.response.cookie(Cookie.create("__Host-theme", "dark").domain("example.test")).json({ ok: true });
        });

        const sent = await harness.send("/cart/broken-cookie", { method: "POST", headers: { Origin: FRONT_END, Accept: "application/json" } });

        expect(sent.response.status).toBe(500);
        expect(sent.response.headers.get("Access-Control-Allow-Origin")).toBe(FRONT_END);
        expect(sent.sessionSetCookie).not.toBeNull();
        expect(sent.setCookies.some((setCookie) => setCookie.startsWith("__Host-theme="))).toBe(false);
        expect(harness.wiring.driver.storedRecords()).toHaveLength(1);
    });

    test("when the resend fails too, the 500 still carries them, without any cookie", async () =>
    {
        const harness = harnessWithCors(CREDENTIALED);

        // The jar fails every flush, so the resend of the session's cookie,
        // which follows the first failure, fails as well.
        harness.wiring.cookieManager.flush = (async () =>
        {
            throw new Error("the cookie jar refused every cookie");
        }) as typeof harness.wiring.cookieManager.flush;

        const sent = await harness.send("/cart/coupon", { method: "POST", headers: { Origin: FRONT_END, Accept: "application/json" } });

        expect(sent.response.status).toBe(500);
        expect(sent.response.headers.get("Access-Control-Allow-Origin")).toBe(FRONT_END);
        expect(sent.setCookies).toEqual([]);
    });

    test("the 503 for a handler that unwound on the drain carries them", async () =>
    {
        const harness = harnessWithCors(CREDENTIALED);
        const broker = RequestAbortBroker.standalone();

        harness.route("POST", "/cart/slow", (context) =>
        {
            context.session.put(CartSession.coupon, "SPRING");
            broker.abortForServerShutdown();
            context.request.signal.throwIfAborted();

            return context.response.json({ ok: true });
        });

        const sent = await harness.send("/cart/slow", { method: "POST", abortBroker: broker, headers: { Origin: FRONT_END, Accept: "application/json" } });

        expect(sent.response.status).toBe(503);
        expect(sent.response.headers.get("Retry-After")).toBe("1");
        expect(sent.response.headers.get("Access-Control-Allow-Origin")).toBe(FRONT_END);
        expect(sent.sessionSetCookie).toBeNull();
        expect(harness.wiring.driver.storedRecords()).toHaveLength(0);
    });
});
