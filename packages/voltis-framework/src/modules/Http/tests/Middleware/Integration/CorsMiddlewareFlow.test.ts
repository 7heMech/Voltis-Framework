import { describe, expect, mock, spyOn, test } from "bun:test";
import { CorsMiddleware } from "#voltis/modules/Http/Cors/CorsMiddleware";
import { CorsRequestProcessor } from "#voltis/modules/Http/Cors/CorsRequestProcessor";
import type { CorsConfig } from "#voltis/modules/Http/Cors/Types/CorsConfig";
import { Context } from "#voltis/modules/Http/Context";
import { HttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";
import type { HttpKernel } from "#voltis/modules/Http/HttpKernel";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { createTestHttpKernel } from "#voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import {
    appendTrail,
    createJsonRequestContext,
    createRequestContext,
    readTrail,
} from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { flushTestLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

class BlockingGlobalMiddleware extends Middleware
{
    public handle(context: Context): HttpResponse
    {
        appendTrail(context, "blocked-global");
        return context.response.text("Blocked by global middleware.", HttpStatus.UNAUTHORIZED);
    }
}

class RouteMarkerMiddleware extends Middleware
{
    public handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        appendTrail(context, "route-middleware");
        return next();
    }
}

function createCorsHttpKernel(globalCorsConfig: CorsConfig | null = null): {
    router: Router;
    middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    corsRequestProcessor: CorsRequestProcessor;
    httpKernel: HttpKernel;
}
{
    const router = new Router();
    const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
    const corsRequestProcessor = new CorsRequestProcessor();

    middlewareGlobalRegistry.registerBeforeMiddleware(new CorsMiddleware(corsRequestProcessor));

    if (globalCorsConfig !== null)
    {
        corsRequestProcessor.configureGlobalPolicy(globalCorsConfig);
    }

    return {
        router,
        middlewareGlobalRegistry,
        corsRequestProcessor,
        httpKernel: createTestHttpKernel(router, middlewareGlobalRegistry, corsRequestProcessor),
    };
}

describe("CorsMiddleware integration", () => {
    describe("HttpKernel handling", () => {
        test("short-circuits allowed preflight requests before deeper middleware and route dispatch", async () => {
            const { router, middlewareGlobalRegistry, httpKernel } = createCorsHttpKernel({
                origins: ["http://frontend.voltis.test"],
                methods: "*",
                headers: "*",
                maxAge: 600,
            });

            middlewareGlobalRegistry.registerBeforeMiddleware(BlockingGlobalMiddleware);

            router.post("/secure", (context) => {
                appendTrail(context, "handler");
                return context.response.empty();
            }).middleware(RouteMarkerMiddleware);
            router.compile(createTestServiceContainer());

            const context = createRequestContext("/secure", {
                method: "OPTIONS",
                headers: {
                    Origin: "http://frontend.voltis.test",
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": "Authorization, X-Trace-Id",
                },
            });

            const response = await httpKernel.handle(context);

            expect(response.status).toBe(HttpStatus.NO_CONTENT);
            expect(response.headers.get("Access-Control-Allow-Origin")).toBe("http://frontend.voltis.test");
            expect(response.headers.get("Access-Control-Allow-Methods")).toBe("POST");
            expect(response.headers.get("Access-Control-Allow-Headers")).toBe("Authorization, X-Trace-Id");
            expect(response.headers.get("Access-Control-Max-Age")).toBe("600");
            expect(response.headers.get("Vary")).toBe(
                "Origin, Access-Control-Request-Method, Access-Control-Request-Headers"
            );
            expect(readTrail(context)).toEqual([]);
        });

        test("denies disallowed preflight origins before deeper middleware runs", async () => {
            const { router, middlewareGlobalRegistry, httpKernel } = createCorsHttpKernel({
                origins: ["http://frontend.voltis.test"],
                methods: "*",
                headers: "*",
            });

            middlewareGlobalRegistry.registerBeforeMiddleware(BlockingGlobalMiddleware);

            router.post("/secure", (context) => {
                appendTrail(context, "handler");
                return context.response.empty();
            }).middleware(RouteMarkerMiddleware);
            router.compile(createTestServiceContainer());

            const context = createRequestContext("/secure", {
                method: "OPTIONS",
                headers: {
                    Origin: "http://evil.voltis.test",
                    "Access-Control-Request-Method": "POST",
                },
            });

            const response = await httpKernel.handle(context);

            expect(response.status).toBe(HttpStatus.FORBIDDEN);
            expect(await response.text()).toBe("CORS preflight request denied.");
            expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
            expect(response.headers.get("Vary")).toBe("Origin, Access-Control-Request-Method");
            expect(readTrail(context)).toEqual([]);
        });

        test("honours group, route, and withoutCors overrides without requiring a global default", async () => {
            const { router, httpKernel } = createCorsHttpKernel();

            router.group("/api", (group) => {
                group.cors({
                    origins: ["http://group.voltis.test"],
                    methods: [HttpMethod.GET],
                });

                group.get("/group", (context) => {
                    return context.response.empty();
                });

                group.get("/route", (context) => {
                    return context.response.setHeader("X-Route-Override", "true").empty();
                }).cors({
                    origins: ["http://route.voltis.test"],
                    methods: [HttpMethod.GET],
                    exposedHeaders: ["X-Route-Override"],
                });

                group.get("/open", (context) => {
                    return context.response.empty();
                }).withoutCors();
            });

            router.compile(createTestServiceContainer());

            const groupResponse = await httpKernel.handle(createRequestContext("/api/group", {
                headers: {
                    Origin: "http://group.voltis.test",
                },
            }));
            const routeResponse = await httpKernel.handle(createRequestContext("/api/route", {
                headers: {
                    Origin: "http://route.voltis.test",
                },
            }));
            const routeFallbackResponse = await httpKernel.handle(createRequestContext("/api/route", {
                headers: {
                    Origin: "http://group.voltis.test",
                },
            }));
            const disabledResponse = await httpKernel.handle(createRequestContext("/api/open", {
                headers: {
                    Origin: "http://group.voltis.test",
                },
            }));

            expect(groupResponse.headers.get("Access-Control-Allow-Origin")).toBe("http://group.voltis.test");
            expect(routeResponse.headers.get("Access-Control-Allow-Origin")).toBe("http://route.voltis.test");
            expect(routeResponse.headers.get("Access-Control-Expose-Headers")).toBe("X-Route-Override");
            expect(routeFallbackResponse.headers.get("Access-Control-Allow-Origin")).toBeNull();
            expect(disabledResponse.headers.get("Access-Control-Allow-Origin")).toBeNull();
        });

        test("continues plain OPTIONS requests to explicit route handlers", async () => {
            const { router, httpKernel } = createCorsHttpKernel({
                origins: ["http://frontend.voltis.test"],
                methods: "*",
                headers: "*",
            });

            router.options("/diagnostics", (context) => {
                appendTrail(context, "options-handler");
                return context.response.text("Options route reached.");
            });
            router.compile(createTestServiceContainer());

            const context = createRequestContext("/diagnostics", {
                method: "OPTIONS",
                headers: {
                    Origin: "http://frontend.voltis.test",
                },
            });

            const response = await httpKernel.handle(context);

            expect(response.status).toBe(HttpStatus.OK);
            expect(await response.text()).toBe("Options route reached.");
            expect(response.headers.get("Access-Control-Allow-Origin")).toBe("http://frontend.voltis.test");
            expect(readTrail(context)).toEqual(["options-handler"]);
        });

        test("answers bare OPTIONS carrying an Origin with the automatic 204 plus simple CORS response headers", async () => {
            // No explicit OPTIONS route and no Access-Control-Request-Method
            // header: the request is not a preflight, so it flows through to
            // the kernel's automatic OPTIONS courtesy, and the simple CORS
            // response headers are applied on middleware unwind like any other
            // non-preflight response.
            const { router, httpKernel } = createCorsHttpKernel({
                origins: ["http://frontend.voltis.test"],
                methods: "*",
                headers: "*",
            });

            router.get("/data", (context) => {
                return context.response.json({ data: [] });
            });
            router.post("/data", (context) => {
                return context.response.empty();
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/data", {
                method: "OPTIONS",
                headers: {
                    Origin: "http://frontend.voltis.test",
                },
            }));

            expect(response.status).toBe(HttpStatus.NO_CONTENT);
            expect(await response.text()).toBe("");
            expect(response.headers.get("Allow")).toBe("GET, HEAD, POST, OPTIONS");
            expect(response.headers.get("Access-Control-Allow-Origin")).toBe("http://frontend.voltis.test");
            // The courtesy itself sets no Vary; the lone Origin entry pins
            // that the simple-response CORS decoration ran on unwind.
            expect(response.headers.get("Vary")).toBe("Origin");
        });

        test("keeps answering preflights whose requested method has no route handler with 405 and the registration-only Allow header", async () => {
            const { router, httpKernel } = createCorsHttpKernel({
                origins: ["http://frontend.voltis.test"],
                methods: "*",
                headers: "*",
            });

            router.get("/data", (context) => {
                return context.response.json({ data: [] });
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/data", {
                method: "OPTIONS",
                headers: {
                    Origin: "http://frontend.voltis.test",
                    "Access-Control-Request-Method": "DELETE",
                },
            }));

            expect(response.status).toBe(HttpStatus.METHOD_NOT_ALLOWED);
            expect(await response.text()).toBe("Method Not Allowed");
            // The preflight 405 advertises only the registered methods — the
            // kernel's automatic OPTIONS courtesy must not widen what a
            // preflight reports, so no OPTIONS is appended here.
            expect(response.headers.get("Allow")).toBe("GET, HEAD");
            expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
            expect(response.headers.get("Vary")).toBe("Origin, Access-Control-Request-Method");
        });

        test("keeps answering preflights that request the OPTIONS method itself with 405 when no explicit OPTIONS route exists", async () => {
            // A preflight asking permission for OPTIONS targets an explicit
            // OPTIONS handler, which this path does not have. The automatic
            // courtesy is kernel render policy and never makes the preflight
            // resolver treat OPTIONS as routable.
            const { router, httpKernel } = createCorsHttpKernel({
                origins: ["http://frontend.voltis.test"],
                methods: "*",
                headers: "*",
            });

            router.get("/data", (context) => {
                return context.response.json({ data: [] });
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/data", {
                method: "OPTIONS",
                headers: {
                    Origin: "http://frontend.voltis.test",
                    "Access-Control-Request-Method": "OPTIONS",
                },
            }));

            expect(response.status).toBe(HttpStatus.METHOD_NOT_ALLOWED);
            expect(await response.text()).toBe("Method Not Allowed");
            expect(response.headers.get("Allow")).toBe("GET, HEAD");
        });

        test("preserves CORS headers on 500 responses from matched routes", async () => {
            const { router, httpKernel } = createCorsHttpKernel({
                origins: ["http://frontend.voltis.test"],
                methods: "*",
                headers: "*",
            });
            const errorSpy = spyOn(console, "error").mockImplementation(() => undefined);

            router.get("/explode", () => {
                throw new Error("Boom.");
            });
            router.compile(createTestServiceContainer());

            const context = createJsonRequestContext("/explode", {
                headers: {
                    Origin: "http://frontend.voltis.test",
                },
            });

            try
            {
                const response = await httpKernel.handle(context);

                // HttpKernel logs the failure via `log()` on an async queue; drain
                // it before restoring `console.error` so Bun does not count the
                // intentional handler error as a leaked test-time console error.
                await flushTestLogger();

                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                const corsErrorBody = JSON.parse(await response.text());
                expect(corsErrorBody.code).toBe("internal_server_error");
                expect(response.headers.get("Access-Control-Allow-Origin")).toBe("http://frontend.voltis.test");
                // The 500 body is content-negotiated (JSON vs HTML by Accept), so the
                // response varies on Accept; CORS additionally varies on Origin. Both
                // axes accumulate into one canonical header — the negotiated renderer
                // adds Accept, then the post-error CORS re-apply adds Origin.
                expect(response.headers.get("Vary")).toBe("Accept, Origin");
            }
            finally
            {
                mock.restore();
                errorSpy.mockRestore();
            }
        });

        test("sets Allow-Credentials on both preflight and normal responses when credentials are enabled", async () => {
            const { router, httpKernel } = createCorsHttpKernel({
                origins: ["http://frontend.voltis.test"],
                methods: "*",
                headers: "*",
                credentials: true,
            });

            router.get("/profile", (context) => {
                return context.response.json({ user: "luke" });
            });
            router.compile(createTestServiceContainer());

            const preflightContext = createRequestContext("/profile", {
                method: "OPTIONS",
                headers: {
                    Origin: "http://frontend.voltis.test",
                    "Access-Control-Request-Method": "GET",
                },
            });

            const normalContext = createRequestContext("/profile", {
                headers: {
                    Origin: "http://frontend.voltis.test",
                },
            });

            const preflightResponse = await httpKernel.handle(preflightContext);
            const normalResponse = await httpKernel.handle(normalContext);

            expect(preflightResponse.status).toBe(HttpStatus.NO_CONTENT);
            expect(preflightResponse.headers.get("Access-Control-Allow-Credentials")).toBe("true");
            expect(preflightResponse.headers.get("Access-Control-Allow-Origin")).toBe("http://frontend.voltis.test");

            expect(normalResponse.status).toBe(HttpStatus.OK);
            expect(normalResponse.headers.get("Access-Control-Allow-Credentials")).toBe("true");
            expect(normalResponse.headers.get("Access-Control-Allow-Origin")).toBe("http://frontend.voltis.test");
        });

        test("sets Access-Control-Expose-Headers on normal responses when configured globally", async () => {
            const { router, httpKernel } = createCorsHttpKernel({
                origins: ["http://frontend.voltis.test"],
                methods: "*",
                headers: "*",
                exposedHeaders: ["X-Trace-Id", "X-Request-Id"],
            });

            router.get("/data", (context) => {
                return context.response
                    .setHeader("X-Trace-Id", "abc123")
                    .setHeader("X-Request-Id", "req-42")
                    .json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/data", {
                headers: {
                    Origin: "http://frontend.voltis.test",
                },
            }));

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.headers.get("Access-Control-Expose-Headers")).toBe("X-Trace-Id, X-Request-Id");
            expect(response.headers.get("Access-Control-Allow-Origin")).toBe("http://frontend.voltis.test");
        });

        test("denies preflight when requested method is not in the configured allow-list", async () => {
            const { router, httpKernel } = createCorsHttpKernel({
                origins: ["http://frontend.voltis.test"],
                methods: [HttpMethod.GET],
                headers: "*",
            });

            router.post("/secure", (context) => {
                return context.response.empty();
            });
            router.compile(createTestServiceContainer());

            const context = createRequestContext("/secure", {
                method: "OPTIONS",
                headers: {
                    Origin: "http://frontend.voltis.test",
                    "Access-Control-Request-Method": "POST",
                },
            });

            const response = await httpKernel.handle(context);

            expect(response.status).toBe(HttpStatus.FORBIDDEN);
            expect(await response.text()).toBe("CORS preflight request denied.");
            expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
        });

        test("denies preflight when a requested header is not in the configured allow-list", async () => {
            const { router, httpKernel } = createCorsHttpKernel({
                origins: ["http://frontend.voltis.test"],
                methods: "*",
                headers: ["Content-Type"],
            });

            router.post("/secure", (context) => {
                return context.response.empty();
            });
            router.compile(createTestServiceContainer());

            const context = createRequestContext("/secure", {
                method: "OPTIONS",
                headers: {
                    Origin: "http://frontend.voltis.test",
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": "Authorization",
                },
            });

            const response = await httpKernel.handle(context);

            expect(response.status).toBe(HttpStatus.FORBIDDEN);
            expect(await response.text()).toBe("CORS preflight request denied.");
            expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
        });

        test("does not add CORS headers to requests that have no Origin header", async () => {
            const { router, httpKernel } = createCorsHttpKernel({
                origins: ["http://frontend.voltis.test"],
                methods: "*",
                headers: "*",
            });

            router.get("/data", (context) => {
                return context.response.json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await httpKernel.handle(createRequestContext("/data"));

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
            expect(response.headers.get("Access-Control-Allow-Credentials")).toBeNull();
            expect(response.headers.get("Vary")).toBeNull();
        });

        test("reflects Access-Control-Allow-Origin as wildcard when origins is configured as *", async () => {
            const { router, httpKernel } = createCorsHttpKernel({
                origins: "*",
                methods: "*",
                headers: "*",
            });

            router.get("/public", (context) => {
                return context.response.json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const preflightContext = createRequestContext("/public", {
                method: "OPTIONS",
                headers: {
                    Origin: "http://any-origin.test",
                    "Access-Control-Request-Method": "GET",
                },
            });

            const normalContext = createRequestContext("/public", {
                headers: {
                    Origin: "http://any-origin.test",
                },
            });

            const preflightResponse = await httpKernel.handle(preflightContext);
            const normalResponse = await httpKernel.handle(normalContext);

            expect(preflightResponse.status).toBe(HttpStatus.NO_CONTENT);
            expect(preflightResponse.headers.get("Access-Control-Allow-Origin")).toBe("*");

            expect(normalResponse.status).toBe(HttpStatus.OK);
            expect(normalResponse.headers.get("Access-Control-Allow-Origin")).toBe("*");
            expect(normalResponse.headers.get("Vary")).toBeNull();
        });
    });
});
