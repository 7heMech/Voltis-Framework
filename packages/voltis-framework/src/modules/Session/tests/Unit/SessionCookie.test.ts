import { describe, expect, test } from "bun:test";

import { Instant } from "@voltis/modules/DateTime/Instant";
import type { Cookie } from "@voltis/modules/Http/Cookies/Cookie";
import { CookieSameSite } from "@voltis/modules/Http/Cookies/Enums/CookieSameSite";
import type { SessionCookieConfig } from "@voltis/modules/Session/Config/SessionConfig";
import { SessionCookie } from "@voltis/modules/Session/Cookies/SessionCookie";
import { SessionToken } from "@voltis/modules/Session/Internal/SessionToken";
import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * The session's cookie sets every attribute itself, so the cookie jar's
 * defaults never reach it: a jar-wide domain, `httpOnly: false`,
 * `SameSite=None` or a blanket `Secure`. These cases write the cookie
 * through a jar whose every default is hostile, and read the
 * `Set-Cookie` header a browser would get.
 */

const NOW: Instant = SessionTestWiring.FROZEN_AT;

/** A cookie jar whose defaults would weaken any cookie that took them. */
const HOSTILE_JAR_DEFAULTS = {
    domain: "example.test",
    httpOnly: false,
    sameSite: CookieSameSite.None,
    secure: true,
    path: "/elsewhere",
} as const;

type WrittenCookie = {
    readonly value: string;
    readonly attributes: ReadonlyMap<string, string>;
};

/** The session cookie as the hostile jar writes it, with its attributes by lower-case name. */
async function writtenThroughHostileJar(
    build: (sessionCookie: SessionCookie) => Cookie,
    options: { readonly cookie?: Partial<SessionCookieConfig>; readonly isProduction?: boolean } = {}
): Promise<WrittenCookie>
{
    const wiring = SessionTestWiring.create({
        session: { cookie: options.cookie ?? {} },
        cookieDefaults: HOSTILE_JAR_DEFAULTS,
        isProduction: options.isProduction ?? false,
    });
    const sessionCookie = new SessionCookie(wiring.settings, options.isProduction ?? false);
    const context = testContext(new Request("http://app.test/"));

    context.response.cookie(build(sessionCookie));
    await wiring.cookieManager.flush(context);

    const header = context.response.headers.getSetCookie()[0] ?? "";
    const [pair = "", ...attributeParts] = header.split(";").map((part) => part.trim());
    const attributes = new Map<string, string>();

    for (const attribute of attributeParts)
    {
        const separatorIndex = attribute.indexOf("=");

        attributes.set(
            (separatorIndex === -1 ? attribute : attribute.slice(0, separatorIndex)).toLowerCase(),
            separatorIndex === -1 ? "" : attribute.slice(separatorIndex + 1)
        );
    }

    return { value: pair.slice(pair.indexOf("=") + 1), attributes: attributes };
}

describe("SessionCookie.carrying() — against a cookie jar with hostile defaults", () =>
{
    SessionTestWiring.installIsolation();

    test("the cookie is HttpOnly, SameSite=Lax, on the configured path, and host-only, whatever the jar's defaults", async () =>
    {
        const written = await writtenThroughHostileJar((sessionCookie) => sessionCookie.carrying(SessionToken.issue().id, NOW.plus({ days: 30 }), NOW, false));

        expect(written.attributes.has("httponly")).toBe(true);
        expect(written.attributes.get("samesite")).toBe("Lax");
        expect(written.attributes.get("path")).toBe("/");
        expect(written.attributes.has("domain")).toBe(false);
    });

    test("it carries the ID encrypted, never as it is", async () =>
    {
        const sessionId = SessionToken.issue().id;
        const written = await writtenThroughHostileJar((sessionCookie) => sessionCookie.carrying(sessionId, NOW.plus({ days: 30 }), NOW, false));

        expect(written.value).not.toBe(sessionId);
        expect(written.value).not.toContain(sessionId);
        expect(written.value.length).toBeGreaterThan(sessionId.length);
    });

    test("its lifetime ends at the session's absolute deadline, to the second, and never after", async () =>
    {
        const written = await writtenThroughHostileJar((sessionCookie) => sessionCookie.carrying(SessionToken.issue().id, NOW.plus({ days: 30, milliseconds: 999 }), NOW, false));

        expect(written.attributes.get("max-age")).toBe(String(30 * 24 * 60 * 60));
    });

    test("a deadline less than a second away, or already past, expires the cookie at once rather than giving it a lifetime", async () =>
    {
        for (const expiresAt of [NOW.plus({ milliseconds: 999 }), NOW, NOW.minus({ hours: 1 })])
        {
            const written = await writtenThroughHostileJar((sessionCookie) => sessionCookie.carrying(SessionToken.issue().id, expiresAt, NOW, false));

            expect(written.attributes.get("max-age")).toBe("0");
        }
    });

    test("with expireOnClose the cookie has no lifetime of its own, so the browser drops it when it closes", async () =>
    {
        const written = await writtenThroughHostileJar(
            (sessionCookie) => sessionCookie.carrying(SessionToken.issue().id, NOW.plus({ days: 30 }), NOW, false),
            { cookie: { expireOnClose: true } }
        );

        expect(written.attributes.has("max-age")).toBe(false);
        expect(written.attributes.has("expires")).toBe(false);
    });

    test("a configured domain, path and SameSite=Strict are the cookie's own", async () =>
    {
        const written = await writtenThroughHostileJar(
            (sessionCookie) => sessionCookie.carrying(SessionToken.issue().id, NOW.plus({ days: 30 }), NOW, false),
            { cookie: { domain: "app.example.com", path: "/app", sameSite: "strict" } }
        );

        expect(written.attributes.get("domain")).toBe("app.example.com");
        expect(written.attributes.get("path")).toBe("/app");
        expect(written.attributes.get("samesite")).toBe("Strict");
    });
});

describe("SessionCookie — when the cookie is Secure", () =>
{
    SessionTestWiring.installIsolation();

    const CASES: readonly (readonly [string, "auto" | boolean, boolean, boolean, boolean])[] = [
        ["auto, over HTTP, outside production", "auto", false, false, false],
        ["auto, over HTTPS, outside production", "auto", false, true, true],
        ["auto, over HTTP, in production", "auto", true, false, true],
        ["true, over HTTP, outside production", true, false, false, true],
        ["false, over HTTPS, in production", false, true, true, false],
    ];

    for (const [label, secure, isProduction, isSecureRequest, expectSecure] of CASES)
    {
        test(`secure ${label} is ${expectSecure ? "" : "not "}Secure, whatever the jar's own default`, async () =>
        {
            const written = await writtenThroughHostileJar(
                (sessionCookie) => sessionCookie.carrying(SessionToken.issue().id, NOW.plus({ days: 30 }), NOW, isSecureRequest),
                { cookie: { secure: secure }, isProduction: isProduction }
            );

            expect(written.attributes.has("secure")).toBe(expectSecure);
        });
    }
});

describe("SessionCookie.expiring()", () =>
{
    SessionTestWiring.installIsolation();

    test("it is empty and already expired, with the same scope as the cookie it removes, so the browser drops that cookie", async () =>
    {
        const carried = await writtenThroughHostileJar((sessionCookie) => sessionCookie.carrying(SessionToken.issue().id, NOW.plus({ days: 30 }), NOW, false));
        const expired = await writtenThroughHostileJar((sessionCookie) => sessionCookie.expiring(false));

        expect(expired.value).toBe("");
        expect(expired.attributes.get("max-age")).toBe("0");
        expect(expired.attributes.get("path")).toBe(carried.attributes.get("path"));
        expect(expired.attributes.has("domain")).toBe(false);
        expect(expired.attributes.has("httponly")).toBe(true);
    });

    test("with a configured domain it names that domain, never the jar's", async () =>
    {
        const expired = await writtenThroughHostileJar((sessionCookie) => sessionCookie.expiring(false), { cookie: { domain: "app.example.com", path: "/app" } });

        expect(expired.attributes.get("domain")).toBe("app.example.com");
        expect(expired.attributes.get("path")).toBe("/app");
    });
});
