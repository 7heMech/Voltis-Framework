import { describe, expect, mock, spyOn, test } from "bun:test";
import { CorsMiddleware } from "@voltis/modules/Http/Cors/CorsMiddleware";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import type { CorsConfig } from "@voltis/modules/Http/Cors/Types/CorsConfig";
import { Context } from "@voltis/modules/Http/Context";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { HttpKernel } from "@voltis/modules/Http/HttpKernel";
import { Router } from "@voltis/modules/Http/Routing/Router";
import {
    appendTrail,
    createRequestContext,
    readTrail,
} from "@voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";

class BlockingGlobalMiddleware extends Middleware
{
    public handle(context: Context): void
    {
        appendTrail(context, "blocked-global");
        context.response.text("Blocked by global middleware.", HttpStatus.UNAUTHORIZED);
    }
}

class RouteMarkerMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        appendTrail(context, "route-middleware");
        await next();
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
        httpKernel: new HttpKernel(router, middlewareGlobalRegistry, corsRequestProcessor),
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
                context.response.empty();
            }).middleware(RouteMarkerMiddleware);
            router.compile();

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
                context.response.empty();
            }).middleware(RouteMarkerMiddleware);
            router.compile();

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
                    context.response.empty();
                });

                group.get("/route", (context) => {
                    context.response.setHeader("X-Route-Override", "true").empty();
                }).cors({
                    origins: ["http://route.voltis.test"],
                    methods: [HttpMethod.GET],
                    exposedHeaders: ["X-Route-Override"],
                });

                group.get("/open", (context) => {
                    context.response.empty();
                }).withoutCors();
            });

            router.compile();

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
                context.response.text("Options route reached.");
            });
            router.compile();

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
            router.compile();

            const context = createRequestContext("/explode", {
                headers: {
                    Origin: "http://frontend.voltis.test",
                },
            });

            try
            {
                const response = await httpKernel.handle(context);

                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(await response.text()).toBe("Internal Server Error");
                expect(response.headers.get("Access-Control-Allow-Origin")).toBe("http://frontend.voltis.test");
                expect(response.headers.get("Vary")).toBe("Origin");
            }
            finally
            {
                mock.restore();
                errorSpy.mockRestore();
            }
        });
    });
});
