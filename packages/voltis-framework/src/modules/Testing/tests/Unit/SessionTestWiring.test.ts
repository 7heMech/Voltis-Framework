import { describe, expect, test } from "bun:test";

import { Clock } from "@voltis/modules/DateTime/Clock";
import { CookieSameSite } from "@voltis/modules/Http/Cookies/Enums/CookieSameSite";
import { SessionConfigInvalidError } from "@voltis/modules/Session/Errors/SessionConfigInvalidError";
import { SessionToken } from "@voltis/modules/Session/Internal/SessionToken";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * `SessionTestWiring` builds a session as a booted app wires it, over
 * the in-memory store, for the session's integration tests. These cases
 * pin what those tests rely on: a seeded session really loads through the
 * lifecycle from the cookie the wiring hands back, the cookie is really
 * encrypted, and the settings are validated as the boot validates them.
 */

describe("SessionTestWiring", () =>
{
    SessionTestWiring.installIsolation();

    test("installIsolation() freezes the clock at FROZEN_AT for each case", () =>
    {
        expect(Clock.now().equals(SessionTestWiring.FROZEN_AT)).toBe(true);
    });

    test("a seeded session loads through the lifecycle from the cookie withSession() hands back", async () =>
    {
        const wiring = SessionTestWiring.create();
        const seeded = await wiring.withSession({ userId: 42, values: { "cart.coupon": "SPRING" } });
        const context = wiring.context(wiring.request("/cart", { cookieHeader: seeded.cookieHeader }));

        await wiring.lifecycle.start(context);

        expect(context.session.id).toBe(seeded.record.id);
        expect(context.session.userId).toBe(42);
        expect(wiring.driver.callsOf("find")).toBe(1);
    });

    test("applicationValuesOf() leaves the framework's own values out, and csrfTokenStoredIn() reads only a well-formed token", () =>
    {
        const storedToken = "A".repeat(43);
        const signedIn = { values: { "cart.coupon": "SPRING", "$csrf_token": storedToken, "$flashed_now": ["notice.status"] } };

        expect(SessionTestWiring.applicationValuesOf(signedIn)).toEqual({ "cart.coupon": "SPRING" });
        expect(SessionTestWiring.csrfTokenStoredIn(signedIn)).toBe(storedToken);
        expect(SessionTestWiring.csrfTokenStoredIn({ values: { "cart.coupon": "SPRING" } })).toBeNull();
        expect(SessionTestWiring.csrfTokenStoredIn({ values: { "$csrf_token": "too-short" } })).toBeNull();
        expect(SessionTestWiring.csrfTokenStoredIn({ values: { "$csrf_token": 42 } })).toBeNull();
    });

    test("the cookie carries the ID encrypted: neither the ID nor its hash appears in the header", async () =>
    {
        const wiring = SessionTestWiring.create();
        const seeded = await wiring.withSession();

        expect(seeded.cookieHeader.startsWith("user_session=")).toBe(true);
        expect(seeded.cookieHeader).not.toContain(seeded.cookieId);
        expect(seeded.cookieHeader).not.toContain(seeded.record.tokenHash);
        expect(seeded.record.tokenHash).toBe((SessionToken.hashOf(seeded.cookieId) as { readonly hash: string }).hash);
    });

    test("loadingOf() reads what the request's cookie led to, and null for a context no session was started for", async () =>
    {
        const wiring = SessionTestWiring.create();
        const seeded = await wiring.withSession();
        const loaded = wiring.context(wiring.request("/", { cookieHeader: seeded.cookieHeader }));
        const absent = wiring.context(wiring.request("/"));
        const neverStarted = wiring.context(wiring.request("/"));

        await wiring.lifecycle.start(loaded);
        await wiring.lifecycle.start(absent);

        expect(wiring.loadingOf(loaded)).toEqual({ outcome: "loaded", record: seeded.record });
        expect(wiring.loadingOf(absent)).toEqual({ outcome: "none", reason: "no-cookie" });
        expect(wiring.loadingOf(neverStarted)).toBeNull();
    });

    test("cookieHeaderFor() presents an ID the server never issued, which names no session", async () =>
    {
        const wiring = SessionTestWiring.create();
        const forged = SessionToken.issue();
        const context = wiring.context(wiring.request("/", { cookieHeader: await wiring.cookieHeaderFor(forged.id) }));

        await wiring.lifecycle.start(context);

        expect(context.session.id).toBeNull();
        expect(wiring.driver.callsOf("find")).toBe(1);
    });

    test("settings are validated as the boot validates them, so a wiring can never run on settings an app could not boot with", () =>
    {
        const refusal = FailureCapture.thrown(
            // @ts-expect-error -- 'none' is not a SessionSameSite, which is the refusal under test.
            () => SessionTestWiring.create({ session: { cookie: { name: "user_session", sameSite: "none" } } }),
            SessionConfigInvalidError
        );

        expect(refusal.message).toContain("session.cookie.sameSite");
    });

    test("the session settings, the cookie jar's defaults and the user id type follow what the case asks for", () =>
    {
        const wiring = SessionTestWiring.create({
            session: { userIdType: "uuid", cookie: { name: "app_session" } },
            cookieDefaults: { domain: "example.test", sameSite: CookieSameSite.None, secure: true },
        });

        expect(wiring.settings.userIdType).toBe("uuid");
        expect(wiring.settings.cookieName).toBe("app_session");
        expect(wiring.kernelOptions().cookieManager).toBe(wiring.cookieManager);
        expect(wiring.kernelOptions().sessionBinding).toBe(wiring.lifecycle);
    });

    test("the manager reaches the same store as the lifecycle, and pruneChunkSize sets how many sessions one chunk of its prune deletes", async () =>
    {
        const wiring = SessionTestWiring.create({ pruneChunkSize: 2 });

        for (let index = 0; index < 5; index += 1)
        {
            await wiring.withSession({ expiresAt: Clock.now() });
        }

        expect(await wiring.manager.pruneExpired(() => true)).toBe(2);
        expect(wiring.driver.storedRecords()).toHaveLength(3);
    });

    test("withSession() stores the client fields and creation instant a case gives", async () =>
    {
        const wiring = SessionTestWiring.create();
        const createdAt = Clock.now().minus({ hours: 1 });
        const seeded = await wiring.withSession({ ipAddress: "203.0.113.7", userAgent: null, createdAt: createdAt });

        expect([seeded.record.ipAddress, seeded.record.userAgent, seeded.record.createdAt.equals(createdAt)]).toEqual(["203.0.113.7", null, true]);
        expect(wiring.driver.storedRecord(seeded.record.id)).toEqual(seeded.record);
    });
});
