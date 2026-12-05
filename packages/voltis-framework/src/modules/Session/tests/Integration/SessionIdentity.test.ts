import { describe, expect, test } from "bun:test";

import { Clock } from "@voltis/modules/DateTime/Clock";
import { SessionInTransactionError } from "@voltis/modules/Session/Errors/SessionInTransactionError";
import { SessionUserNotAttachedError } from "@voltis/modules/Session/Errors/SessionUserNotAttachedError";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import { SessionSchema } from "@voltis/modules/Session/SessionSchema";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import type { SessionBrowser } from "@voltis/modules/Testing/Internal/Session/SessionBrowser";
import type { SessionKernelHarnessOptions } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * Changing who a session belongs to, through the real kernel: a new ID,
 * the session discarded, a user attached or detached, and a user's other
 * sessions revoked. The ID a visitor held before signing in must never
 * name the signed-in session, or whoever planted that ID (session
 * fixation) would share it; and the CSRF token goes with the old
 * identity, so a token read before signing in does not work after.
 */

const CartSession = SessionSchema.define("cart", { coupon: SessionSchema.value<string>() });

/**
 * A harness with the routes an app's sign-in and sign-out flows use: one
 * per identity change, one that reads the session back, and the CSRF
 * token's two halves.
 */
function harnessWithIdentityRoutes(options: SessionKernelHarnessOptions = {}): SessionKernelHarness
{
    const harness = SessionKernelHarness.create(options);

    harness.route("POST", "/sign-in", (context) =>
    {
        context.session.attachUser(Number(context.request.header("X-User-Id") ?? "42"));

        return context.response.json({ ok: true });
    });
    harness.route("POST", "/detach", (context) =>
    {
        context.session.detachUser();

        return context.response.json({ ok: true });
    });
    harness.route("POST", "/sign-out", (context) =>
    {
        context.session.invalidate();

        return context.response.json({ ok: true });
    });
    harness.route("POST", "/regenerate", (context) =>
    {
        context.session.regenerate();

        return context.response.json({ ok: true });
    });
    harness.route("POST", "/cart/coupon", (context) =>
    {
        context.session.put(CartSession.coupon, "SPRING");

        return context.response.json({ ok: true });
    });
    harness.route("GET", "/me", (context) =>
    {
        return context.response.json({
            id: context.session.id,
            userId: context.session.userId,
            coupon: context.session.get(CartSession.coupon) ?? null,
        });
    });
    harness.route("GET", "/csrf", (context) => context.response.json({ token: context.session.csrfToken() }));
    harness.route("POST", "/csrf/verify", (context) =>
    {
        return context.response.json({ valid: context.session.verifyCsrfToken(context.request.header("X-CSRF-Token")) });
    });

    return harness;
}

const JSON_REQUEST = { Accept: "application/json" } as const;

/** What `GET /me` answers for whatever session the browser holds. */
async function whoIs(browser: SessionBrowser): Promise<unknown>
{
    return await (await browser.send("/me", { headers: JSON_REQUEST })).response.json();
}

/** What `GET /me` answers for the cookie header given. */
async function whoHolds(harness: SessionKernelHarness, cookieHeader: string | null): Promise<unknown>
{
    return await (await harness.send("/me", { cookieHeader: cookieHeader, headers: JSON_REQUEST })).response.json();
}

/** The session's CSRF token, read through the browser's session. */
async function csrfTokenOf(browser: SessionBrowser): Promise<string>
{
    return ((await (await browser.send("/csrf", { headers: JSON_REQUEST })).response.json()) as { readonly token: string }).token;
}

/** Whether the browser's session accepts `token`. */
async function acceptsToken(browser: SessionBrowser, token: string): Promise<boolean>
{
    const sent = await browser.send("/csrf/verify", { method: "POST", headers: { ...JSON_REQUEST, "X-CSRF-Token": token } });

    return ((await sent.response.json()) as { readonly valid: boolean }).valid;
}

/** The seconds a `Set-Cookie` header's `Max-Age` gives, or `null` when it gives none. */
function maxAgeOf(setCookie: string | null): number | null
{
    const match = /;\s*max-age=(\d+)/iu.exec(setCookie ?? "");

    return match === null ? null : Number(match[1]);
}

describe("SessionIdentity — regenerate()", () =>
{
    SessionTestWiring.installIsolation();

    test("on a session that is not stored it changes nothing: no row, no cookie, no write", async () =>
    {
        const harness = harnessWithIdentityRoutes();
        const sent = await harness.send("/regenerate", { method: "POST", headers: JSON_REQUEST });

        expect(sent.setCookies).toEqual([]);
        expect(harness.wiring.driver.storedRecords()).toEqual([]);
        expect(harness.wiring.driver.calls).toEqual([]);
    });

    test("on a stored session it keeps the row, its user and its values under a new ID, and the old ID stops working", async () =>
    {
        const harness = harnessWithIdentityRoutes();
        const seeded = await harness.wiring.withSession({ userId: 42, values: { "cart.coupon": "SPRING" } });
        const browser = harness.browser();

        browser.cookieHeader = seeded.cookieHeader;

        const rotated = await browser.send("/regenerate", { method: "POST", headers: JSON_REQUEST });

        expect(rotated.sessionSetCookie).not.toBeNull();
        expect(await whoIs(browser)).toEqual({ id: seeded.record.id, userId: 42, coupon: "SPRING" });
        expect(await whoHolds(harness, seeded.cookieHeader)).toEqual({ id: null, userId: null, coupon: null });
    });
});

describe("SessionIdentity — invalidate()", () =>
{
    SessionTestWiring.installIsolation();

    test("deletes the row and expires the browser's cookie, so neither the old cookie nor the browser finds a session", async () =>
    {
        const harness = harnessWithIdentityRoutes();
        const seeded = await harness.wiring.withSession({ userId: 42, values: { "cart.coupon": "SPRING" } });
        const browser = harness.browser();

        browser.cookieHeader = seeded.cookieHeader;

        const signedOut = await browser.send("/sign-out", { method: "POST", headers: JSON_REQUEST });

        expect(maxAgeOf(signedOut.sessionSetCookie)).toBe(0);
        expect(browser.cookieHeader).toBeNull();
        expect(harness.wiring.driver.storedRecords()).toEqual([]);
        expect(await whoHolds(harness, seeded.cookieHeader)).toEqual({ id: null, userId: null, coupon: null });
    });

    test("the expiring cookie keeps the session cookie's own scope against a cookie jar whose default domain is set, so it names the browser's cookie", async () =>
    {
        const harness = harnessWithIdentityRoutes({ cookieDefaults: { domain: "example.test", path: "/app" } });
        const seeded = await harness.wiring.withSession({ userId: 42 });
        const signedOut = await harness.send("/sign-out", { method: "POST", cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });
        const attributes = (signedOut.sessionSetCookie ?? "").split(";").map((attribute) => attribute.trim().toLowerCase());

        expect(attributes.some((attribute) => attribute.startsWith("domain="))).toBe(false);
        expect(attributes).toContain("path=/");
        expect(attributes).toContain("httponly");
        expect(attributes).toContain("max-age=0");
    });

    test("the expiring cookie names the configured session domain when one is set", async () =>
    {
        const harness = harnessWithIdentityRoutes({ session: { cookie: { domain: "example.test" } } });
        const seeded = await harness.wiring.withSession({ userId: 42 });
        const signedOut = await harness.send("/sign-out", { method: "POST", cookieHeader: seeded.cookieHeader, headers: JSON_REQUEST });

        expect((signedOut.sessionSetCookie ?? "").toLowerCase()).toContain("domain=example.test");
        expect(maxAgeOf(signedOut.sessionSetCookie)).toBe(0);
    });

    test("on a session that is not stored there is nothing to delete, and no cookie is sent", async () =>
    {
        const harness = harnessWithIdentityRoutes();
        const sent = await harness.send("/sign-out", { method: "POST", headers: JSON_REQUEST });

        expect(sent.setCookies).toEqual([]);
        expect(harness.wiring.driver.calls).toEqual([]);
    });

    test("a write after it in the same request starts a new session under a new row id, with no user, a new ID and a new CSRF token", async () =>
    {
        const harness = harnessWithIdentityRoutes();

        harness.route("POST", "/sign-out-and-note", (context) =>
        {
            context.session.invalidate();
            context.session.put(CartSession.coupon, "GUEST");

            return context.response.json({ ok: true });
        });

        const seeded = await harness.wiring.withSession({ userId: 42, values: { "cart.coupon": "SPRING" } });
        const browser = harness.browser();

        browser.cookieHeader = seeded.cookieHeader;

        const oldToken = await csrfTokenOf(browser);

        await browser.send("/sign-out-and-note", { method: "POST", headers: JSON_REQUEST });

        const after = (await whoIs(browser)) as { readonly id: string; readonly userId: unknown; readonly coupon: unknown };

        expect([after.userId, after.coupon]).toEqual([null, "GUEST"]);
        expect(after.id).not.toBe(seeded.record.id);
        expect(await acceptsToken(browser, oldToken)).toBe(false);
        expect(await whoHolds(harness, seeded.cookieHeader)).toEqual({ id: null, userId: null, coupon: null });
    });
});

describe("SessionIdentity — attachUser()", () =>
{
    SessionTestWiring.installIsolation();

    test("signing in rotates the ID: the pre-sign-in cookie neither loads the signed-in session nor writes into it", async () =>
    {
        const harness = harnessWithIdentityRoutes();
        const guest = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });
        const browser = harness.browser();

        browser.cookieHeader = guest.cookieHeader;
        await browser.send("/sign-in", { method: "POST", headers: JSON_REQUEST });

        const fixated = await harness.send("/cart/coupon", { method: "POST", cookieHeader: guest.cookieHeader, headers: JSON_REQUEST });
        const fixatedSessionRow = harness.wiring.driver.storedRecords().find((record) => record.id !== guest.record.id);

        expect(await whoIs(browser)).toEqual({ id: guest.record.id, userId: 42, coupon: "SPRING" });
        expect(await whoHolds(harness, guest.cookieHeader)).toEqual({ id: null, userId: null, coupon: null });
        expect(harness.wiring.loadingOf(fixated.context)).toEqual({ outcome: "none", reason: "unknown-id" });
        expect(fixatedSessionRow?.userId).toBeNull();
        expect(harness.wiring.driver.storedRecord(guest.record.id)?.userId).toBe(42);
    });

    test("keeps a guest's values, and starts the absolute deadline again from the sign-in", async () =>
    {
        const harness = harnessWithIdentityRoutes();
        const guest = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" }, expiresAt: Clock.now().plus({ hours: 1 }) });
        const signedIn = await harness.send("/sign-in", { method: "POST", cookieHeader: guest.cookieHeader, headers: JSON_REQUEST });
        const stored = harness.wiring.driver.storedRecord(guest.record.id);
        const absoluteTimeoutMs = harness.wiring.settings.absoluteTimeoutMs;

        expect(stored === null ? null : SessionTestWiring.applicationValuesOf(stored)).toEqual({ "cart.coupon": "SPRING" });
        expect(stored?.expiresAt.equals(Clock.now().plus({ milliseconds: absoluteTimeoutMs }))).toBe(true);
        expect(maxAgeOf(signedIn.sessionSetCookie)).toBe(absoluteTimeoutMs / 1_000);
    });

    test("replaces the CSRF token: one read before signing in is refused after it, and the new one is accepted", async () =>
    {
        const harness = harnessWithIdentityRoutes();
        const browser = harness.browser();
        const guestToken = await csrfTokenOf(browser);

        expect(await acceptsToken(browser, guestToken)).toBe(true);

        await browser.send("/sign-in", { method: "POST", headers: JSON_REQUEST });

        const signedInToken = await csrfTokenOf(browser);

        expect(signedInToken).not.toBe(guestToken);
        expect(await acceptsToken(browser, guestToken)).toBe(false);
        expect(await acceptsToken(browser, signedInToken)).toBe(true);
    });

    test("a guest with no stored session is stored by signing in, with no values of the app's in it, and the new CSRF token", async () =>
    {
        const harness = harnessWithIdentityRoutes();
        const browser = harness.browser();
        const signedIn = await browser.send("/sign-in", { method: "POST", headers: JSON_REQUEST });
        const stored = harness.wiring.driver.storedRecords();

        expect(signedIn.sessionSetCookie).not.toBeNull();
        expect(stored.map((record) => [record.userId, SessionTestWiring.applicationValuesOf(record)])).toEqual([[42, {}]]);
        expect(stored.map((record) => SessionTestWiring.csrfTokenStoredIn(record) === null)).toEqual([false]);
        expect(await whoIs(browser)).toEqual({ id: stored[0]?.id, userId: 42, coupon: null });
    });

    test("signing in as another user over a signed-in session keeps that session's values: invalidate() first is how an app gets a clean one", async () =>
    {
        const harness = harnessWithIdentityRoutes();
        const seeded = await harness.wiring.withSession({ userId: 7, values: { "cart.coupon": "SEVENS" } });

        await harness.send("/sign-in", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { ...JSON_REQUEST, "X-User-Id": "42" } });

        const stored = harness.wiring.driver.storedRecord(seeded.record.id);

        expect([stored?.userId, stored === null ? null : SessionTestWiring.applicationValuesOf(stored)]).toEqual([42, { "cart.coupon": "SEVENS" }]);
        expect(stored?.tokenHash).not.toBe(seeded.record.tokenHash);
    });
});

describe("SessionIdentity — detachUser()", () =>
{
    SessionTestWiring.installIsolation();

    test("removes the user, keeps the values, rotates the ID and replaces the CSRF token", async () =>
    {
        const harness = harnessWithIdentityRoutes();
        const seeded = await harness.wiring.withSession({ userId: 42, values: { "cart.coupon": "SPRING" } });
        const browser = harness.browser();

        browser.cookieHeader = seeded.cookieHeader;

        const tokenBefore = await csrfTokenOf(browser);
        const detached = await browser.send("/detach", { method: "POST", headers: JSON_REQUEST });

        expect(detached.sessionSetCookie).not.toBeNull();
        expect(await whoIs(browser)).toEqual({ id: seeded.record.id, userId: null, coupon: "SPRING" });
        expect(await whoHolds(harness, seeded.cookieHeader)).toEqual({ id: null, userId: null, coupon: null });
        expect(await acceptsToken(browser, tokenBefore)).toBe(false);
    });

    test("on a session with no user it changes nothing: no rotation, no write and no cookie", async () =>
    {
        const harness = harnessWithIdentityRoutes();
        const guest = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });

        harness.wiring.driver.clearCalls();

        const sent = await harness.send("/detach", { method: "POST", cookieHeader: guest.cookieHeader, headers: JSON_REQUEST });

        expect(sent.setCookies).toEqual([]);
        expect(harness.wiring.driver.calls.map((call) => call.verb)).toEqual(["find"]);
        expect(harness.wiring.driver.storedRecord(guest.record.id)).toEqual(guest.record);
    });
});

describe("SessionIdentity — revokeOthers()", () =>
{
    SessionTestWiring.installIsolation();

    /** A harness with a route that signs out the user's other sessions, signing in first when asked. */
    function harnessWithRevokeRoute(): SessionKernelHarness
    {
        const harness = harnessWithIdentityRoutes();

        harness.route("POST", "/sign-out-others", async (context) =>
        {
            if (context.request.header("X-Sign-In-First") === "yes")
            {
                context.session.attachUser(42);
            }

            const revokedCount = await context.session.revokeOthers();

            return context.response.json({ revokedCount: revokedCount });
        });

        return harness;
    }

    test("deletes the user's other sessions now, spares the one asking and every other user's", async () =>
    {
        const harness = harnessWithRevokeRoute();
        const asking = await harness.wiring.withSession({ userId: 42 });
        const otherDevice = await harness.wiring.withSession({ userId: 42 });
        const someoneElse = await harness.wiring.withSession({ userId: 9 });
        const sent = await harness.send("/sign-out-others", { method: "POST", cookieHeader: asking.cookieHeader, headers: JSON_REQUEST });

        expect(await sent.response.json()).toEqual({ revokedCount: 1 });
        expect(harness.wiring.driver.storedRecords().map((record) => record.id).sort()).toEqual([asking.record.id, someoneElse.record.id].sort());
        expect(await whoHolds(harness, otherDevice.cookieHeader)).toEqual({ id: null, userId: null, coupon: null });
        expect(await whoHolds(harness, asking.cookieHeader)).toEqual({ id: asking.record.id, userId: 42, coupon: null });
    });

    test("after signing in within the same request it signs that user out everywhere else, and the new session is stored", async () =>
    {
        const harness = harnessWithRevokeRoute();
        const elsewhere = await harness.wiring.withSession({ userId: 42 });
        const browser = harness.browser();
        const sent = await browser.send("/sign-out-others", { method: "POST", headers: { ...JSON_REQUEST, "X-Sign-In-First": "yes" } });
        const stored = harness.wiring.driver.storedRecords();

        expect(await sent.response.json()).toEqual({ revokedCount: 1 });
        expect(stored.map((record) => record.userId)).toEqual([42]);
        expect(stored[0]?.id).not.toBe(elsewhere.record.id);
        expect(await whoIs(browser)).toEqual({ id: stored[0]?.id, userId: 42, coupon: null });
    });

    test("with no user attached it throws SessionUserNotAttachedError and deletes nothing", async () =>
    {
        const harness = harnessWithIdentityRoutes();
        const met: unknown[] = [];

        harness.route("POST", "/guest-sign-out-others", async (context) =>
        {
            met.push(await FailureCapture.rejection(async () => await context.session.revokeOthers()));

            return context.response.json({ ok: true });
        });

        const guest = await harness.wiring.withSession();
        const someone = await harness.wiring.withSession({ userId: 42 });

        await harness.send("/guest-sign-out-others", { method: "POST", cookieHeader: guest.cookieHeader, headers: JSON_REQUEST });

        expect(met[0]).toBeInstanceOf(SessionUserNotAttachedError);
        expect(harness.wiring.driver.callsOf("deleteForUser")).toBe(0);
        expect(harness.wiring.driver.storedRecord(someone.record.id)).toEqual(someone.record);
    });

    test("inside a database transaction it is refused with SessionInTransactionError, and deletes nothing", async () =>
    {
        ensureTestLoggerBootstrapped();

        const fakeDatabase = FakeDatabase.create();

        try
        {
            const wiring = SessionTestWiring.create({ databaseManager: fakeDatabase.manager });
            const asking = await wiring.withSession({ userId: 42 });
            const otherDevice = await wiring.withSession({ userId: 42 });
            const context = wiring.context(wiring.request("/sign-out-others", { method: "POST", cookieHeader: asking.cookieHeader }));

            await wiring.lifecycle.start(context);

            const failure = await fakeDatabase.manager.connection().transaction(async () =>
            {
                return await FailureCapture.rejection(async () => await context.session.revokeOthers());
            });

            expect(failure).toBeInstanceOf(SessionInTransactionError);
            expect((failure as SessionInTransactionError).operation).toBe("revoke a user's other sessions");
            expect(wiring.driver.callsOf("deleteForUser")).toBe(0);
            expect(wiring.driver.storedRecord(otherDevice.record.id)).toEqual(otherDevice.record);
        }
        finally
        {
            await fakeDatabase.release();
        }
    });
});

describe("SessionIdentity — the CSRF token goes with the user", () =>
{
    SessionTestWiring.installIsolation();

    /** A token in the stored token's shape: 43 characters of base64url. */
    const STORED_TOKEN = "D".repeat(43);

    test("a stored session holding no token is given one as a user is attached, and the token is stored with the signed-in session", async () =>
    {
        const harness = harnessWithIdentityRoutes();
        const guest = await harness.wiring.withSession({ values: { "cart.coupon": "SPRING" } });

        await harness.send("/sign-in", { method: "POST", cookieHeader: guest.cookieHeader, headers: JSON_REQUEST });

        const stored = harness.wiring.driver.storedRecord(guest.record.id);

        expect(guest.record.values[SessionFrameworkKeys.CSRF_TOKEN]).toBeUndefined();
        expect(stored === null ? null : SessionTestWiring.csrfTokenStoredIn(stored)).not.toBeNull();
    });

    test("a stored token that is not a token's shape, as a row edited by hand holds, is replaced by a well-formed one as a user is attached", async () =>
    {
        const harness = harnessWithIdentityRoutes();
        const guest = await harness.wiring.withSession({ values: { [SessionFrameworkKeys.CSRF_TOKEN]: "edited-by-hand" } });

        await harness.send("/sign-in", { method: "POST", cookieHeader: guest.cookieHeader, headers: JSON_REQUEST });

        const stored = harness.wiring.driver.storedRecord(guest.record.id);
        const storedToken = stored === null ? null : SessionTestWiring.csrfTokenStoredIn(stored);

        expect(storedToken).not.toBeNull();
        expect(storedToken).not.toBe("edited-by-hand");
    });

    test("signing in replaces a well-formed token the guest's session held, so the stored token changes with the user", async () =>
    {
        const harness = harnessWithIdentityRoutes();
        const guest = await harness.wiring.withSession({ values: { [SessionFrameworkKeys.CSRF_TOKEN]: STORED_TOKEN } });

        await harness.send("/sign-in", { method: "POST", cookieHeader: guest.cookieHeader, headers: JSON_REQUEST });

        const stored = harness.wiring.driver.storedRecord(guest.record.id);

        expect(stored === null ? null : SessionTestWiring.csrfTokenStoredIn(stored)).not.toBe(STORED_TOKEN);
    });

    test("detaching the user from a stored session that holds no token gives it one", async () =>
    {
        const harness = harnessWithIdentityRoutes();
        const signedIn = await harness.wiring.withSession({ userId: 42 });

        await harness.send("/detach", { method: "POST", cookieHeader: signedIn.cookieHeader, headers: JSON_REQUEST });

        const stored = harness.wiring.driver.storedRecord(signedIn.record.id);

        expect(stored?.userId).toBeNull();
        expect(stored === null ? null : SessionTestWiring.csrfTokenStoredIn(stored)).not.toBeNull();
    });

    test("detachUser() on a guest leaves the token as it is: one read before it is still accepted after", async () =>
    {
        const harness = harnessWithIdentityRoutes();
        const browser = harness.browser();
        const guestToken = await csrfTokenOf(browser);

        await browser.send("/detach", { method: "POST", headers: JSON_REQUEST });

        expect(await acceptsToken(browser, guestToken)).toBe(true);
    });
});
