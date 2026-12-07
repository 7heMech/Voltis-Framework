import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { Context } from "@voltis/modules/Http/Context";
import { CacheControl } from "@voltis/modules/Http/Headers/CacheControl";
import { CacheHeaderGuard } from "@voltis/modules/Http/Headers/CacheHeaderGuard";
import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { installCapturingLogger, warningsCapturedBy } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * `CacheHeaderGuard` decides, as a response is finalised, what its cache
 * headers let a cache do. A response that sets a cookie, or was marked
 * as built for one visitor, is narrowed to private, whatever cache
 * headers it carried: a shared cache that stored it would hand one
 * visitor's cookie or data to the next. Every other response is private
 * unless application code declared it public.
 */

/** The reason a response must stay private, or none. */
type PrivacyReason = "cookie" | "mark" | "both" | "neither";

const EVERY_REASON: readonly PrivacyReason[] = ["cookie", "mark", "both", "neither"];

/**
 * What the guard leaves in `Cache-Control` for each written value: on a
 * response that must stay private, and on one that need not.
 */
const DECISION_TABLE: readonly (readonly [string, string | null, string, string | null])[] = [
    // [label, written value, when it must stay private, when it need not (null: as written)]
    ["no value", null, "private, no-cache", "private, no-cache"],
    ["an unreadable value", "public, max-age = 60", "private, no-store", null],
    ["no-store", "no-store", "no-store", null],
    ["no-store beside public", "public, no-store", "public, no-store", null],
    ["a plain private", "private, max-age=60", "private, max-age=60", null],
    ["private beside public", "private, public, max-age=60", "private, max-age=60", null],
    ["private beside s-maxage", "private, s-maxage=600", "private", null],
    ["public", "public, max-age=60", "private, max-age=60", null],
    ["s-maxage alone", "s-maxage=600", "private", null],
    ["proxy-revalidate", "max-age=60, proxy-revalidate", "private, max-age=60", null],
    ["a private naming fields", 'private="set-cookie", max-age=60', "private, max-age=60", null],
    ["a no-cache naming fields", 'no-cache="set-cookie", max-age=60', "private, max-age=60", null],
    ["a plain no-cache", "no-cache", "private, no-cache", null],
    ["public in capitals", "PUBLIC, MAX-AGE=60", "private, max-age=60", null],
];

let capture: ReturnType<typeof installCapturingLogger>;
let transport: CapturingTransport;

beforeEach(() =>
{
    capture = installCapturingLogger();
    transport = capture.transport;
});

afterEach(() =>
{
    capture.restore();
});

/** A response to a request for `path`, private for `reason`, carrying `cacheControl` when one is given. */
function responseWith(reason: PrivacyReason, cacheControl: string | null, path: string = "/news"): Context
{
    const context = testContext(new Request(`http://app.test${path}`));

    if (cacheControl !== null)
    {
        context.response.setHeader("Cache-Control", cacheControl);
    }

    if (reason === "cookie" || reason === "both")
    {
        context.response.headers.append("Set-Cookie", "theme=dark; Path=/; HttpOnly");
    }

    if (reason === "mark" || reason === "both")
    {
        context.response.forbidSharedCaching();
    }

    return context;
}

describe("CacheHeaderGuard — the decision table", () =>
{
    for (const [label, written, whenPrivate, whenNot] of DECISION_TABLE)
    {
        for (const reason of EVERY_REASON)
        {
            const expected = reason === "neither" ? (whenNot ?? written) : whenPrivate;

            test(`${label}, with ${reason === "neither" ? "no reason to stay private" : `the ${reason === "both" ? "cookie and the mark" : reason}`}, leaves ${expected}`, () =>
            {
                const context = responseWith(reason, written);

                new CacheHeaderGuard().apply(context, context.response);

                expect(context.response.headers.get("Cache-Control")).toBe(expected);
            });
        }
    }

    test("what a narrowed value keeps, it keeps in the order it was written, after private", () =>
    {
        const context = responseWith("cookie", "public, max-age=60, must-revalidate, no-transform, stale-if-error=30");

        new CacheHeaderGuard().apply(context, context.response);

        expect(context.response.headers.get("Cache-Control")).toBe("private, max-age=60, must-revalidate, no-transform, stale-if-error=30");
    });
});

describe("CacheHeaderGuard — the headers a CDN reads in place of Cache-Control", () =>
{
    const CDN_HEADERS: readonly string[] = [
        "CDN-Cache-Control",
        "cdn-cache-control",
        "Cloudflare-CDN-Cache-Control",
        "Vercel-CDN-Cache-Control",
        "Edge-Cache-Control",
        "Surrogate-Control",
        "SURROGATE-CONTROL",
        "Edge-Control",
        "X-Accel-Expires",
    ];

    test("every one is removed from a response that must stay private", () =>
    {
        for (const reason of ["cookie", "mark", "both"] as const)
        {
            const context = responseWith(reason, "public, max-age=60");

            for (const headerName of CDN_HEADERS)
            {
                context.response.setHeader(headerName, "max-age=600");
            }

            new CacheHeaderGuard().apply(context, context.response);

            for (const headerName of CDN_HEADERS)
            {
                expect([reason, headerName, context.response.headers.has(headerName)]).toEqual([reason, headerName, false]);
            }
        }
    });

    test("every one is left on a response that need not stay private", () =>
    {
        const context = responseWith("neither", "public, max-age=60");

        for (const headerName of CDN_HEADERS)
        {
            context.response.setHeader(headerName, "max-age=600");
        }

        new CacheHeaderGuard().apply(context, context.response);

        for (const headerName of CDN_HEADERS)
        {
            expect(context.response.headers.get(headerName)).toBe("max-age=600");
        }
    });

    test("a header whose name only resembles one is left alone", () =>
    {
        const context = responseWith("cookie", null);

        context.response.setHeader("X-Cache-Controller", "on");
        context.response.setHeader("Cache-Status", "hit");

        new CacheHeaderGuard().apply(context, context.response);

        expect(context.response.headers.get("X-Cache-Controller")).toBe("on");
        expect(context.response.headers.get("Cache-Status")).toBe("hit");
    });

    test("cdnCacheControl() sets the standard header, which the guard keeps on a response that need not stay private", () =>
    {
        const context = responseWith("neither", null);

        context.response.cdnCacheControl(CacheControl.public().maxAge(600));
        new CacheHeaderGuard().apply(context, context.response);

        expect(context.response.headers.get("CDN-Cache-Control")).toBe("public, max-age=600");
        expect(context.response.headers.get("Cache-Control")).toBe("private, no-cache");
    });
});

describe("CacheHeaderGuard — the mark", () =>
{
    test("it survives reset(), so an error rendered after the session was used still stays private", () =>
    {
        const context = responseWith("mark", "public, max-age=60");

        context.response.reset();
        context.response.setHeader("Cache-Control", "public, max-age=60");
        new CacheHeaderGuard().apply(context, context.response);

        expect(context.response.isSharedCachingForbidden).toBe(true);
        expect(context.response.headers.get("Cache-Control")).toBe("private, max-age=60");
    });
});

describe("CacheHeaderGuard — the warning", () =>
{
    test("it warns, on HTTP, when it removed a directive or a header declaring the response shareable, naming the route", async () =>
    {
        const guard = new CacheHeaderGuard();
        const context = responseWith("cookie", "public, s-maxage=600");

        context.response.setHeader("Surrogate-Control", "max-age=600");
        guard.noteMatchedRoute(context, "GET", "/news/:slug");
        guard.apply(context, context.response);

        const warnings = await warningsCapturedBy(transport);

        expect(warnings).toHaveLength(1);
        expect(warnings[0]?.message).toContain("narrowed to private");
        expect(warnings[0]?.context).toMatchObject({
            route: "GET /news/:slug",
            path: "/news",
            removedCacheControlDirectives: ["public", "s-maxage"],
            removedHeaders: ["surrogate-control"],
        });
    });

    test("it warns once per route across many requests, and again for another route", async () =>
    {
        const guard = new CacheHeaderGuard();

        for (const routePath of ["/news", "/news", "/news", "/weather"])
        {
            const context = responseWith("cookie", "public, max-age=60", routePath);

            guard.noteMatchedRoute(context, "GET", routePath);
            guard.apply(context, context.response);
        }

        expect((await warningsCapturedBy(transport)).map((warning) => (warning.context as Record<string, unknown> | undefined)?.["route"])).toEqual(["GET /news", "GET /weather"]);
    });

    test("a request that matched no route is named by its method, once", async () =>
    {
        const guard = new CacheHeaderGuard();

        for (let request = 0; request < 3; request += 1)
        {
            const context = responseWith("cookie", "public, max-age=60", `/missing-${request}`);

            guard.apply(context, context.response);
        }

        expect((await warningsCapturedBy(transport)).map((warning) => (warning.context as Record<string, unknown> | undefined)?.["route"])).toEqual(["GET (no matched route)"]);
    });

    test("the warning names every way a response is marked as one visitor's, the session's CSRF token among them, and the remedy that covers each: a route without the session and the signed-in user", async () =>
    {
        const guard = new CacheHeaderGuard();
        const context = responseWith("mark", "public, max-age=60");

        guard.apply(context, context.response);

        const message = (await warningsCapturedBy(transport))[0]?.message ?? "";

        for (const cause of ["set a cookie", "read the session", "the session's CSRF token", "loaded the signed-in user", "forbidSharedCaching()"])
        {
            expect(message).toContain(cause);
        }

        expect(message).toContain("runs neither the session middleware nor the middleware that loads the signed-in user");
    });

    test("nothing is logged when the guard narrowed nothing that declared the response shareable", async () =>
    {
        for (const written of [null, "no-store", "private, max-age=60", "max-age=60", 'private="set-cookie"', "public, max-age = 60"])
        {
            const context = responseWith("cookie", written);

            new CacheHeaderGuard().apply(context, context.response);
        }

        expect(await warningsCapturedBy(transport)).toEqual([]);
    });

    test("the warning carries neither the cookie nor anything the response holds", async () =>
    {
        const guard = new CacheHeaderGuard();
        const context = responseWith("neither", "public, max-age=60");

        context.response.headers.append("Set-Cookie", "user_session=SECRET-COOKIE-VALUE; Path=/; HttpOnly");
        context.response.json({ account: "SECRET-BODY-VALUE" });
        guard.apply(context, context.response);

        const warnings = await warningsCapturedBy(transport);

        expect(warnings).toHaveLength(1);
        expect(JSON.stringify(warnings)).not.toContain("SECRET-COOKIE-VALUE");
        expect(JSON.stringify(warnings)).not.toContain("SECRET-BODY-VALUE");
    });
});
