import { afterEach, describe, expect, test } from "bun:test";
import { rmSync, symlinkSync } from "node:fs";

import type { Context } from "#voltis/modules/Http/Context";
import { Cookie } from "#voltis/modules/Http/Cookies/Cookie";
import type { CorsConfig } from "#voltis/modules/Http/Cors/Types/CorsConfig";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { PublicFileIndex } from "#voltis/modules/Http/PublicFiles/PublicFileIndex";
import { SecurityHeaderStamper } from "#voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";
import { PublicFolderBuilder } from "#voltis/modules/Testing/Internal/FileSystem/PublicFolderBuilder";
import { ensureTestLoggerBootstrapped, installCapturingLogger, warningsCapturedBy } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionKernelHarness } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "#voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * A public file is answered ahead of routing, as the last step of the
 * application's global middleware: so a file wins over a route of the
 * same path, the global middleware, CORS and the security headers apply
 * to it, and nothing a route declares does, which means no session is
 * started and no cookie set. Only a `GET` or a `HEAD` is answered with a
 * file, and a file that has gone, or is now reached through a link, is
 * answered as any path with no file is.
 */

const FRONT_END = "https://front.example.test";
const CORS_POLICY: CorsConfig = { origins: [FRONT_END], methods: ["GET"], headers: "*", credentials: false };

/** Marks every response it sees, so a case can tell the global middleware ran. */
class GlobalMarkingMiddleware extends Middleware
{
    public static readonly displayName: string = "GlobalMarkingMiddleware";

    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        context.response.setHeader("X-Global-Middleware", "ran");

        return await next();
    }
}

/** Sets a cookie on every response, as an application's tracking middleware might. */
class CookieSettingMiddleware extends Middleware
{
    public static readonly displayName: string = "CookieSettingMiddleware";

    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        context.response.cookie(Cookie.create("visitor", "1").plain());

        return await next();
    }
}

/** Marks a response, registered on a route only, so a case can tell no route's middleware ran. */
class RouteMarkingMiddleware extends Middleware
{
    public static readonly displayName: string = "RouteMarkingMiddleware";

    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        context.response.setHeader("X-Route-Middleware", "ran");

        return await next();
    }
}

type Scenario = {
    readonly harness: SessionKernelHarness;
    readonly folder: PublicFolderBuilder;
};

/** A kernel serving a public folder holding `/site.css` and `/robots.txt`, with the default security headers. */
function scenario(options: { readonly cors?: CorsConfig } = {}): Scenario
{
    // Building the index writes a debug record, as the server's start does.
    ensureTestLoggerBootstrapped();

    const folder = PublicFolderBuilder.create().file("site.css", "body {}").file("robots.txt", "User-agent: *");
    const index = new PublicFileIndex({ publicFolderPath: folder.publicFolder, refreshesOnMiss: false });

    index.build();

    const harness = SessionKernelHarness.create({
        publicFileIndex: index,
        securityHeaderStamper: SecurityHeaderStamper.withDefaultPolicy(),
        ...(options.cors === undefined ? {} : { cors: options.cors }),
    });

    return { harness: harness, folder: folder };
}

describe("public files through the kernel", () =>
{
    SessionTestWiring.installIsolation();

    afterEach(() =>
    {
        PublicFolderBuilder.removeAll();
    });

    test("a file wins over a route of the same path", async () =>
    {
        const { harness } = scenario();

        harness.route("GET", "/site.css", (context) => context.response.text("the route"));

        const sent = await harness.send("/site.css");

        expect(sent.response.status).toBe(200);
        expect(await sent.response.text()).toBe("body {}");
    });

    test.each(["POST", "PUT", "PATCH", "DELETE"])("a %s is never answered with a file, and reaches the route of its path", async (method) =>
    {
        const { harness } = scenario();

        harness.route(method, "/site.css", (context) => context.response.text(`the ${method} route`));

        const sent = await harness.send("/site.css", { method: method });

        expect(await sent.response.text()).toBe(`the ${method} route`);
    });

    test("a HEAD is answered with the file's headers and no body", async () =>
    {
        const { harness } = scenario();
        const sent = await harness.send("/site.css", { method: "HEAD" });

        expect(sent.response.status).toBe(200);
        expect(sent.response.headers.get("Content-Length")).toBe("7");
        expect(await sent.response.text()).toBe("");
    });

    test("the global middleware runs for a file, and no route's middleware does", async () =>
    {
        const { harness } = scenario();

        harness.middlewareGlobalRegistry.registerBeforeMiddleware(new GlobalMarkingMiddleware());
        harness.plainRoute("GET", "/site.css", (context) => context.response.text("the route")).middleware(RouteMarkingMiddleware);

        const sent = await harness.send("/site.css");

        expect(sent.response.headers.get("X-Global-Middleware")).toBe("ran");
        expect(sent.response.headers.get("X-Route-Middleware")).toBeNull();
    });

    test("a file starts no session and sets no cookie, though a route of its path has the session", async () =>
    {
        const { harness } = scenario();

        harness.route("GET", "/site.css", (context) => context.response.text("the route"));

        const sent = await harness.send("/site.css");

        expect(sent.setCookies).toEqual([]);
        expect(sent.sessionSetCookie).toBeNull();
    });

    test("an allowed origin gets the CORS headers for a file, and another origin gets none", async () =>
    {
        const { harness } = scenario({ cors: CORS_POLICY });
        const allowed = await harness.send("/site.css", { headers: { Origin: FRONT_END } });
        const other = await harness.send("/site.css", { headers: { Origin: "https://other.example.test" } });

        expect(allowed.response.headers.get("Access-Control-Allow-Origin")).toBe(FRONT_END);
        expect(other.response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    });

    test("a file carries the security headers", async () =>
    {
        const { harness } = scenario();
        const sent = await harness.send("/site.css");

        expect(sent.response.headers.get("X-Content-Type-Options")).toBe("nosniff");
        expect(sent.response.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
    });

    test("a file removed after the walk falls through to the route of its path, or to the 404", async () =>
    {
        const { harness, folder } = scenario();

        harness.route("GET", "/site.css", (context) => context.response.text("the route"));
        rmSync(folder.pathOf("site.css"));
        rmSync(folder.pathOf("robots.txt"));

        expect(await (await harness.send("/site.css")).response.text()).toBe("the route");
        expect((await harness.send("/robots.txt", { headers: { Accept: "application/json" } })).response.status).toBe(404);
    });

    test("a file swapped for a link after the walk is not served, and its target never reaches the client", async () =>
    {
        const { harness, folder } = scenario();

        rmSync(folder.pathOf("robots.txt"));
        symlinkSync(folder.outsideFile("secret.txt", "SECRET"), folder.pathOf("robots.txt"));

        const sent = await harness.send("/robots.txt", { headers: { Accept: "application/json" } });

        expect(sent.response.status).toBe(404);
        expect(await sent.response.text()).not.toContain("SECRET");
    });

    test("a cookie set by the global middleware narrows the file's cache headers to private, with a warning", async () =>
    {
        const { transport, restore } = installCapturingLogger();

        try
        {
            const { harness } = scenario();

            harness.middlewareGlobalRegistry.registerBeforeMiddleware(new CookieSettingMiddleware());

            const sent = await harness.send("/site.css");

            expect(sent.setCookies.some((setCookie) => setCookie.startsWith("visitor="))).toBe(true);
            expect(sent.response.headers.get("Cache-Control")).toBe("private, no-cache");

            const warnings = await warningsCapturedBy(transport);

            expect(warnings.map((warning) => warning.message)).toEqual([
                expect.stringContaining("its cache headers were narrowed to private") as unknown as string,
            ]);
        }
        finally
        {
            restore();
        }
    });
});
