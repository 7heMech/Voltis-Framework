import { describe, expect, test } from "bun:test";

import type { Context } from "@voltis/modules/Http/Context";
import { Controller } from "@voltis/modules/Http/Controllers/Controller";
import { bindController } from "@voltis/modules/Http/Controllers/ControllerBinder";
import { Cookie } from "@voltis/modules/Http/Cookies/Cookie";
import { ControllerExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/ControllerExceptionHandler";
import { HttpExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/HttpExceptionHandler";
import { NotFoundException } from "@voltis/modules/Http/Exceptions/NotFoundException";
import { CacheControl } from "@voltis/modules/Http/Headers/CacheControl";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import { SessionSchema } from "@voltis/modules/Session/SessionSchema";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import type { SentRequest } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * Every response the kernel answers leaves through the cache guard, and
 * every one leaves private unless application code declared it public.
 * These cases run each path the kernel answers through a real kernel,
 * once on a route with no session and once on a route that read the
 * session, and read the `Cache-Control` the client gets. A path that
 * skipped the guard, or a writer after it that changed the header, would
 * leave a response a shared cache could store.
 */

const NoticeSession = SessionSchema.define("notice", { status: SessionSchema.value<string>() });

/** A route on which the handler reads the session, or one with no session at all. */
type RouteVariant = "no session" | "session read";

const BOTH_VARIANTS: readonly RouteVariant[] = ["no session", "session read"];

class PageNotFoundException extends NotFoundException
{
    public static override readonly displayName: string = "PageNotFoundException";
}

/** The global layer, rendering a page of its own for one exception. */
class PageNotFoundHandler extends HttpExceptionHandler
{
    public static readonly displayName: string = "PageNotFoundHandler";

    public override async render(_error: unknown, context: Context): Promise<HttpResponse | null>
    {
        return context.response.json({ message: "No such page." }, 404);
    }
}

class RenderCrashException extends Error {}

/** A global handler whose render throws, which the kernel answers with its fallback 500. */
class CrashingHandler extends HttpExceptionHandler
{
    public static readonly displayName: string = "CrashingHandler";

    public override async render(): Promise<HttpResponse | null>
    {
        throw new Error("the handler itself failed");
    }
}

/** The controller layer, rendering a page of its own for anything its controller throws. */
class ReportControllerExceptionHandler extends ControllerExceptionHandler
{
    public static readonly displayName: string = "ReportControllerExceptionHandler";

    public override async render(_error: unknown, context: Context): Promise<HttpResponse | null>
    {
        return context.response.json({ message: "The report could not be built." }, 422);
    }
}

export class ReportControllerDefinition extends Controller
{
    public static readonly displayName: string = "ReportController";

    protected static override exceptionHandler = ReportControllerExceptionHandler;

    public async show(context: Context): Promise<HttpResponse>
    {
        readSessionWhenThereIsOne(context);

        throw new Error("the report failed");
    }
}

const ReportController = bindController(ReportControllerDefinition);

/** A global middleware that answers without calling the route. */
class MaintenanceMiddleware extends Middleware
{
    public static readonly displayName: string = "MaintenanceMiddleware";

    public async handle(context: Context, _next: MiddlewareNext): Promise<HttpResponse>
    {
        return context.response.json({ message: "Down for maintenance." }, 503);
    }
}

/** Reads the session when the route has one, which marks the response as one no shared cache may store. */
function readSessionWhenThereIsOne(context: Context | RouteContext): void
{
    if (context.request.header("X-Variant") === "session read")
    {
        context.session.get(NoticeSession.status);
    }
}

/** A harness with one route of each variant at `path`, both answered by `handler`. */
function harnessWith(
    method: string,
    path: string,
    handler: (context: RouteContext) => HttpResponse | Promise<HttpResponse>,
    options: Parameters<typeof SessionKernelHarness.create>[0] = {}
): SessionKernelHarness
{
    const harness = SessionKernelHarness.create({
        exceptionHandlers: [
            { exceptions: [PageNotFoundException], handler: PageNotFoundHandler },
            { exceptions: [RenderCrashException], handler: CrashingHandler },
        ],
        ...options,
    });

    harness.plainRoute(method, path, (context) =>
    {
        readSessionWhenThereIsOne(context);

        return handler(context);
    });
    harness.route(method, `/session${path}`, (context) =>
    {
        readSessionWhenThereIsOne(context);

        return handler(context);
    });

    return harness;
}

/** Sends the request for `variant`, with a stored session's cookie on the session route. */
async function sendAs(harness: SessionKernelHarness, variant: RouteVariant, path: string, options: { readonly method?: string; readonly abortBroker?: RequestAbortBroker } = {}): Promise<SentRequest>
{
    const seeded = await harness.wiring.withSession({ values: { "notice.status": "Saved" } });

    return await harness.send(variant === "no session" ? path : `/session${path}`, {
        method: options.method ?? "GET",
        headers: { Accept: "application/json", "X-Variant": variant },
        ...(variant === "session read" ? { cookieHeader: seeded.cookieHeader } : {}),
        ...(options.abortBroker === undefined ? {} : { abortBroker: options.abortBroker }),
    });
}

/** Reads the whole body, so a streamed response settles. */
async function settled(sent: SentRequest): Promise<SentRequest>
{
    await sent.response.text();

    return sent;
}

/** Each path the kernel answers, with the Cache-Control it must leave with. */
const PATHS: readonly {
    readonly label: string;
    readonly expected: string;
    readonly run: (variant: RouteVariant) => Promise<SentRequest>;
}[] = [
    {
        label: "a handler's success",
        expected: "private, no-cache",
        run: async (variant) => await sendAs(harnessWith("GET", "/page", (context) => context.response.json({ ok: true })), variant, "/page"),
    },
    {
        label: "a redirect",
        expected: "private, no-cache",
        run: async (variant) => await sendAs(harnessWith("GET", "/page", (context) => context.response.redirect("/elsewhere")), variant, "/page"),
    },
    {
        label: "a 304 from notModified()",
        expected: "private, no-cache",
        run: async (variant) => await sendAs(harnessWith("GET", "/page", (context) => context.response.notModified()), variant, "/page"),
    },
    {
        label: "a HEAD request answered by the GET route",
        expected: "private, no-cache",
        run: async (variant) => await sendAs(harnessWith("GET", "/page", (context) => context.response.json({ ok: true })), variant, "/page", { method: "HEAD" }),
    },
    {
        label: "the framework default rendering a thrown error",
        expected: "private, no-cache",
        run: async (variant) => await sendAs(harnessWith("GET", "/page", () =>
        {
            throw new Error("boom");
        }), variant, "/page"),
    },
    {
        label: "the framework default rendering an HTTP exception",
        expected: "private, no-cache",
        run: async (variant) => await sendAs(harnessWith("GET", "/page", () =>
        {
            throw new NotFoundException();
        }), variant, "/page"),
    },
    {
        label: "a global exception handler's render",
        expected: "private, no-cache",
        run: async (variant) => await sendAs(harnessWith("GET", "/page", () =>
        {
            throw new PageNotFoundException();
        }), variant, "/page"),
    },
    {
        label: "the fallback 500 after an exception handler crashed",
        expected: "private, no-cache",
        run: async (variant) => await sendAs(harnessWith("GET", "/page", () =>
        {
            throw new RenderCrashException("boom");
        }), variant, "/page"),
    },
    {
        label: "the 500 for a client that left before dispatch",
        expected: "private, no-cache",
        run: async (variant) =>
        {
            const broker = RequestAbortBroker.standalone();

            broker.abortForClientDisconnect();

            return await sendAs(harnessWith("GET", "/page", (context) => context.response.json({ ok: true })), variant, "/page", { abortBroker: broker });
        },
    },
    {
        label: "the 503 for a handler that unwound on the drain",
        expected: "private, no-cache",
        run: async (variant) =>
        {
            const broker = RequestAbortBroker.standalone();

            return await sendAs(harnessWith("GET", "/page", (context) =>
            {
                broker.abortForServerShutdown();
                context.request.signal.throwIfAborted();

                return context.response.json({ ok: true });
            }), variant, "/page", { abortBroker: broker });
        },
    },
    {
        label: "a stream",
        expected: "private, no-cache",
        run: async (variant) => await settled(await sendAs(harnessWith("GET", "/page", (context) => context.response.stream(async (stream) =>
        {
            await stream.write("chunk");
        })), variant, "/page")),
    },
    {
        label: "an event stream, which keeps its own directives",
        expected: "private, no-cache, no-transform",
        run: async (variant) => await settled(await sendAs(harnessWith("GET", "/page", (context) => context.response.eventStream(async (stream) =>
        {
            await stream.send({ ok: true });
            stream.close();
        })), variant, "/page")),
    },
    {
        label: "the 500 after a cookie flush failed",
        expected: "private, no-cache",
        run: async (variant) => await sendAs(harnessWith("GET", "/page", (context) => context.response.cookie(Cookie.create("__Host-theme", "dark").domain("example.test")).json({ ok: true })), variant, "/page"),
    },
];

describe("every response path the kernel answers leaves private", () =>
{
    SessionTestWiring.installIsolation();

    for (const path of PATHS)
    {
        for (const variant of BOTH_VARIANTS)
        {
            test(`${path.label}, on a route with ${variant === "no session" ? "no session" : "the session read"}, leaves as ${path.expected}`, async () =>
            {
                const sent = await path.run(variant);

                expect(sent.response.headers.get("Cache-Control")).toBe(path.expected);
                expect(sent.response.headers.has("Surrogate-Control")).toBe(false);
            });
        }
    }

    test("a short-circuiting global middleware's answer leaves private", async () =>
    {
        const harness = harnessWith("GET", "/page", (context) => context.response.json({ ok: true }));

        harness.middlewareGlobalRegistry.registerBeforeMiddleware(new MaintenanceMiddleware());

        const sent = await sendAs(harness, "no session", "/page");

        expect(sent.response.status).toBe(503);
        expect(sent.response.headers.get("Cache-Control")).toBe("private, no-cache");
    });

    test("the 404, the 405 and the OPTIONS courtesy answer leave private", async () =>
    {
        const harness = harnessWith("GET", "/page", (context) => context.response.json({ ok: true }));
        const notFound = await harness.send("/missing", { headers: { Accept: "application/json" } });
        const notAllowed = await harness.send("/page", { method: "POST", headers: { Accept: "application/json" } });
        const options = await harness.send("/page", { method: "OPTIONS" });

        expect([notFound.response.status, notFound.response.headers.get("Cache-Control")]).toEqual([404, "private, no-cache"]);
        expect([notAllowed.response.status, notAllowed.response.headers.get("Cache-Control")]).toEqual([405, "private, no-cache"]);
        expect([options.response.status, options.response.headers.get("Cache-Control")]).toEqual([204, "private, no-cache"]);
    });

    test("a controller exception handler's render leaves private, on a route with no session and with the session read", async () =>
    {
        for (const variant of BOTH_VARIANTS)
        {
            const harness = SessionKernelHarness.create();

            harness.container.registerFrameworkSingleton(ReportControllerDefinition, new ReportControllerDefinition());
            harness.container.registerFrameworkSingleton(ReportControllerExceptionHandler, new ReportControllerExceptionHandler());
            harness.plainRoute("GET", "/report", ReportController.show);
            harness.route("GET", "/session/report", ReportController.show);

            const sent = await sendAs(harness, variant, "/report");

            expect([variant, sent.response.status, sent.response.headers.get("Cache-Control")]).toEqual([variant, 422, "private, no-cache"]);
        }
    });

    test("a failed session save's 500 leaves private, with no session cookie", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.route("POST", "/write", (context) =>
        {
            context.session.put(NoticeSession.status, "Saved");

            return context.response.json({ ok: true });
        });
        harness.wiring.driver.failNext("create", new Error("the store is down"));

        const sent = await harness.send("/write", { method: "POST", headers: { Accept: "application/json" } });

        expect(sent.response.status).toBe(500);
        expect(sent.response.headers.get("Cache-Control")).toBe("private, no-cache");
        expect(sent.sessionSetCookie).toBeNull();
    });

    test("a response that read the session varies on Cookie, and one that did not does not", async () =>
    {
        const harness = harnessWith("GET", "/page", (context) => context.response.json({ ok: true }));
        const read = await sendAs(harness, "session read", "/page");
        const unread = await harness.send("/session/page", { headers: { Accept: "application/json" } });

        expect(read.response.headers.get("Vary")).toContain("Cookie");
        expect(unread.response.headers.get("Vary") ?? "").not.toContain("Cookie");
    });
});

describe("the cache guard is the last writer of the cache headers", () =>
{
    SessionTestWiring.installIsolation();

    /** A route that declares itself public at a CDN and in browsers, and sets a cookie. */
    function declaredPublicWithCookie(context: RouteContext): HttpResponse
    {
        return context.response
            .cacheControl(CacheControl.public().maxAge(60).sharedMaxAge(600))
            .cdnCacheControl(CacheControl.public().maxAge(600))
            .setHeader("Surrogate-Control", "max-age=600")
            .cookie(Cookie.create("theme", "dark").plain())
            .json({ ok: true });
    }

    test("a response declared public that sets a cookie leaves private, with no CDN header, and the security headers stamped after add none", async () =>
    {
        const harness = harnessWith("GET", "/page", declaredPublicWithCookie);
        const sent = await harness.send("/page", { headers: { Accept: "application/json" } });

        expect(sent.response.headers.get("Cache-Control")).toBe("private, max-age=60");
        expect(sent.response.headers.has("CDN-Cache-Control")).toBe(false);
        expect(sent.response.headers.has("Surrogate-Control")).toBe(false);
        expect(sent.response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    });

    test("the same response to HEAD, rebuilt without its body, keeps what the guard left", async () =>
    {
        const harness = harnessWith("GET", "/page", declaredPublicWithCookie);
        const sent = await harness.send("/page", { method: "HEAD" });

        expect(sent.response.headers.get("Cache-Control")).toBe("private, max-age=60");
        expect(sent.response.headers.has("CDN-Cache-Control")).toBe(false);
    });

    test("with CORS on, an error rendered after the session was read keeps what the guard left once CORS is applied again", async () =>
    {
        const harness = harnessWith("GET", "/page", () =>
        {
            throw new Error("boom");
        }, { cors: { origins: ["https://front.example.test"], credentials: true } });
        const seeded = await harness.wiring.withSession({ values: { "notice.status": "Saved" } });
        const sent = await harness.send("/session/page", {
            cookieHeader: seeded.cookieHeader,
            headers: { Accept: "application/json", Origin: "https://front.example.test", "X-Variant": "session read" },
        });

        expect(sent.response.status).toBe(500);
        expect(sent.response.headers.get("Access-Control-Allow-Origin")).toBe("https://front.example.test");
        expect(sent.response.headers.get("Cache-Control")).toBe("private, no-cache");
    });

    test("a public response that sets no cookie and reads no session stays public", async () =>
    {
        const harness = harnessWith("GET", "/page", (context) => context.response.cacheControl(CacheControl.public().maxAge(60)).json({ ok: true }));
        const sent = await harness.send("/page", { headers: { Accept: "application/json" } });

        expect(sent.response.headers.get("Cache-Control")).toBe("public, max-age=60");
    });
});
