import { describe, expect, test } from "bun:test";
import { Context } from "#voltis/modules/Http/Context";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { Router } from "#voltis/modules/Http/Routing/Router";
import {
    appendTrail,
    createRequestContext,
    readTrail,
} from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

class RouteBeforeMiddleware extends Middleware
{
    public handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        appendTrail(context, "route-before");
        return next();
    }
}

class FirstRouteAfterMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const response = await next();
        appendTrail(context, "first-route-after");
        return response;
    }
}

class SecondRouteAfterMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const response = await next();
        appendTrail(context, "second-route-after");
        return response;
    }
}

class ParentGroupBeforeMiddleware extends Middleware
{
    public handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        appendTrail(context, "parent-group-before");
        return next();
    }
}

class ChildGroupBeforeMiddleware extends Middleware
{
    public handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        appendTrail(context, "child-group-before");
        return next();
    }
}

class ParentGroupAfterMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const response = await next();
        appendTrail(context, "parent-group-after");
        return response;
    }
}

class ChildGroupAfterMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const response = await next();
        appendTrail(context, "child-group-after");
        return response;
    }
}

class ExcludedGroupBeforeMiddleware extends Middleware
{
    public handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        appendTrail(context, "excluded-group-before");
        return next();
    }
}

class ExcludedGroupAfterMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const response = await next();
        appendTrail(context, "excluded-group-after");
        return response;
    }
}

class BlockingRouteMiddleware extends Middleware
{
    public handle(context: Context): HttpResponse
    {
        appendTrail(context, "blocked-route");
        return context.response.text("Blocked by route middleware.", HttpStatus.FORBIDDEN);
    }
}

describe("Router middleware integration", () => {
    describe("dispatch", () => {
        test("wraps the handler with route middleware and preserves after registration order", async () => {
            const router = new Router();

            router.get("/dashboard", (context) => {
                appendTrail(context, "handler");
                return context.response.empty();
            })
                .middleware(RouteBeforeMiddleware)
                .afterMiddleware(FirstRouteAfterMiddleware, SecondRouteAfterMiddleware);

            router.compile(createTestServiceContainer());

            const context = createRequestContext("/dashboard");
            const result = await router.dispatch(context);

            expect(result.status).toBe("matched");
            expect(readTrail(context)).toEqual([
                "route-before",
                "handler",
                "first-route-after",
                "second-route-after",
            ]);
        });

        test("merges parent and child group middleware predictably across nested groups", async () => {
            const router = new Router();

            router.group("/admin", (adminGroup) => {
                adminGroup.middleware(ParentGroupBeforeMiddleware);
                adminGroup.afterMiddleware(ParentGroupAfterMiddleware);

                adminGroup.group("/reports", (reportsGroup) => {
                    reportsGroup.middleware(ChildGroupBeforeMiddleware);
                    reportsGroup.afterMiddleware(ChildGroupAfterMiddleware);
                    reportsGroup.get("/daily", (context) => {
                        appendTrail(context, "handler");
                        return context.response.empty();
                    });
                });
            });

            router.compile(createTestServiceContainer());

            const context = createRequestContext("/admin/reports/daily");
            const result = await router.dispatch(context);

            expect(result.status).toBe("matched");
            expect(readTrail(context)).toEqual([
                "parent-group-before",
                "child-group-before",
                "handler",
                "parent-group-after",
                "child-group-after",
            ]);
        });

        test("excludes inherited group middleware from a specific route", async () => {
            const router = new Router();

            router.group("/admin", (adminGroup) => {
                adminGroup.middleware(ExcludedGroupBeforeMiddleware);
                adminGroup.afterMiddleware(ExcludedGroupAfterMiddleware);

                adminGroup.get("/public", (context) => {
                    appendTrail(context, "handler");
                    return context.response.empty();
                }).withoutMiddleware(ExcludedGroupBeforeMiddleware, ExcludedGroupAfterMiddleware);
            });

            router.compile(createTestServiceContainer());

            const context = createRequestContext("/admin/public");
            const result = await router.dispatch(context);

            expect(result.status).toBe("matched");
            expect(readTrail(context)).toEqual([
                "handler",
            ]);
        });

        test("short-circuits the handler when route middleware does not call next()", async () => {
            const router = new Router();

            router.get("/private", (context) => {
                appendTrail(context, "handler");
                return context.response.empty();
            }).middleware(BlockingRouteMiddleware);

            router.compile(createTestServiceContainer());

            const context = createRequestContext("/private");
            const result = await router.dispatch(context);

            expect(result.status).toBe("matched");
            expect(context.response.status).toBe(HttpStatus.FORBIDDEN);
            expect(readTrail(context)).toEqual([
                "blocked-route",
            ]);
        });

        test("rejects route middleware mutations after the router has been compiled", () => {
            const router = new Router();
            const routeDefinitionBuilder = router.get("/users", (context) => {
                return context.response.empty();
            });

            router.compile(createTestServiceContainer());

            expect(() => {
                routeDefinitionBuilder.afterMiddleware(FirstRouteAfterMiddleware);
            }).toThrow("Cannot modify routes after the router has been compiled.");
        });
    });
});
