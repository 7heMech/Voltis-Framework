import { describe, expect, test } from "bun:test";
import { Context } from "@voltis/modules/Http/Context";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { Router } from "@voltis/modules/Http/Routing/Router";

type TrailContext = Pick<Context, "get" | "set">;

function createRequestContext(path: string, init: RequestInit = {}): Context
{
    return Context.create(new Request(`https://voltis.test${path}`, init));
}

function appendTrail(context: TrailContext, label: string): void
{
    const trail = context.get<string[]>("trail") ?? [];
    trail.push(label);
    context.set("trail", trail);
}

function readTrail(context: TrailContext): string[]
{
    return context.get<string[]>("trail") ?? [];
}

class RouteBeforeMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        appendTrail(context, "route-before");
        await next();
    }
}

class FirstRouteAfterMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        await next();
        appendTrail(context, "first-route-after");
    }
}

class SecondRouteAfterMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        await next();
        appendTrail(context, "second-route-after");
    }
}

class ParentGroupBeforeMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        appendTrail(context, "parent-group-before");
        await next();
    }
}

class ChildGroupBeforeMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        appendTrail(context, "child-group-before");
        await next();
    }
}

class ParentGroupAfterMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        await next();
        appendTrail(context, "parent-group-after");
    }
}

class ChildGroupAfterMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        await next();
        appendTrail(context, "child-group-after");
    }
}

class ExcludedGroupBeforeMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        appendTrail(context, "excluded-group-before");
        await next();
    }
}

class ExcludedGroupAfterMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        await next();
        appendTrail(context, "excluded-group-after");
    }
}

class BlockingRouteMiddleware extends Middleware
{
    public handle(context: Context): void
    {
        appendTrail(context, "blocked-route");
        context.response.text("Blocked by route middleware.", HttpStatus.FORBIDDEN);
    }
}

describe("Router middleware integration", () => {
    describe("dispatch", () => {
        test("wraps the handler with route middleware and preserves after registration order", async () => {
            const router = new Router();

            router.get("/dashboard", (context) => {
                appendTrail(context, "handler");
            })
                .middleware(RouteBeforeMiddleware)
                .afterMiddleware(FirstRouteAfterMiddleware, SecondRouteAfterMiddleware);

            router.compile();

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
                    });
                });
            });

            router.compile();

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
                }).withoutMiddleware(ExcludedGroupBeforeMiddleware, ExcludedGroupAfterMiddleware);
            });

            router.compile();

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
            }).middleware(BlockingRouteMiddleware);

            router.compile();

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
            const routeDefinitionBuilder = router.get("/users", () => {
                return undefined;
            });

            router.compile();

            expect(() => {
                routeDefinitionBuilder.afterMiddleware(FirstRouteAfterMiddleware);
            }).toThrow("Cannot modify routes after the router has been compiled.");
        });
    });
});
