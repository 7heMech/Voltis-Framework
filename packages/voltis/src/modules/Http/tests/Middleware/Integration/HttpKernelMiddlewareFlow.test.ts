import { describe, expect, mock, spyOn, test } from "bun:test";
import { Context } from "@voltis/modules/Http/Context";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { HttpKernel } from "@voltis/modules/Http/HttpKernel";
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

class GlobalBeforeMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        appendTrail(context, "global-before");
        await next();
    }
}

class FirstGlobalAfterMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        await next();
        appendTrail(context, "first-global-after");
    }
}

class SecondGlobalAfterMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        await next();
        appendTrail(context, "second-global-after");
    }
}

class ExcludedGlobalMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<void>
    {
        appendTrail(context, "excluded-global");
        await next();
    }
}

class BlockingGlobalMiddleware extends Middleware
{
    public handle(context: Context): void
    {
        appendTrail(context, "blocked-global");
        context.response.text("Blocked by global middleware.", HttpStatus.UNAUTHORIZED);
    }
}

class ThrowingRouteMiddleware extends Middleware
{
    public async handle(_context: Context, _next: MiddlewareNext): Promise<void>
    {
        throw new Error("Route middleware exploded.");
    }
}

class LeakingGlobalNextMiddleware extends Middleware
{
    public static leakedNext: MiddlewareNext | null = null;

    public static reset(): void
    {
        this.leakedNext = null;
    }

    public async handle(_context: Context, next: MiddlewareNext): Promise<void>
    {
        LeakingGlobalNextMiddleware.leakedNext = next;
        await next();
    }
}

class LeakingRouteNextMiddleware extends Middleware
{
    public static leakedNext: MiddlewareNext | null = null;

    public static reset(): void
    {
        this.leakedNext = null;
    }

    public async handle(_context: Context, next: MiddlewareNext): Promise<void>
    {
        LeakingRouteNextMiddleware.leakedNext = next;
        await next();
    }
}

describe("HttpKernel middleware integration", () => {
    describe("handle", () => {
        test("runs global middleware around matched requests and preserves after registration order", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = new HttpKernel(router, middlewareGlobalRegistry);

            middlewareGlobalRegistry.registerBeforeMiddleware(GlobalBeforeMiddleware);
            middlewareGlobalRegistry.registerAfterMiddleware(
                FirstGlobalAfterMiddleware,
                SecondGlobalAfterMiddleware
            );

            router.get("/dashboard", (context) => {
                appendTrail(context, "handler");
                context.response.empty();
            });
            router.compile();

            const context = createRequestContext("/dashboard");
            const response = await httpKernel.handle(context);

            expect(response.status).toBe(HttpStatus.NO_CONTENT);
            expect(readTrail(context)).toEqual([
                "global-before",
                "handler",
                "first-global-after",
                "second-global-after",
            ]);
        });

        test("excludes matching global middleware for matched routes but still runs it for unmatched requests", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = new HttpKernel(router, middlewareGlobalRegistry);

            middlewareGlobalRegistry.registerBeforeMiddleware(ExcludedGlobalMiddleware);

            router.get("/public", (context) => {
                appendTrail(context, "handler");
                context.response.empty();
            }).withoutMiddleware(ExcludedGlobalMiddleware);
            router.compile();

            const matchedContext = createRequestContext("/public");
            const matchedResponse = await httpKernel.handle(matchedContext);

            expect(matchedResponse.status).toBe(HttpStatus.NO_CONTENT);
            expect(readTrail(matchedContext)).toEqual([
                "handler",
            ]);

            const unmatchedContext = createRequestContext("/missing");
            const unmatchedResponse = await httpKernel.handle(unmatchedContext);

            expect(unmatchedResponse.status).toBe(HttpStatus.NOT_FOUND);
            expect(readTrail(unmatchedContext)).toEqual([
                "excluded-global",
            ]);
        });

        test("runs the global middleware pipeline for not found, method not allowed, and redirect outcomes", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = new HttpKernel(router, middlewareGlobalRegistry);

            middlewareGlobalRegistry.registerBeforeMiddleware(GlobalBeforeMiddleware);
            middlewareGlobalRegistry.registerAfterMiddleware(FirstGlobalAfterMiddleware);

            router.get("/articles", (context) => {
                appendTrail(context, "handler");
                context.response.empty();
            });
            router.get("/posts/:id", (context) => {
                appendTrail(context, "handler");
                context.response.empty();
            });
            router.compile();

            const scenarios = [
                {
                    label: "not found",
                    context: createRequestContext("/missing"),
                    expectedStatus: HttpStatus.NOT_FOUND,
                },
                {
                    label: "method not allowed",
                    context: createRequestContext("/articles", {
                        method: "POST",
                    }),
                    expectedStatus: HttpStatus.METHOD_NOT_ALLOWED,
                },
                {
                    label: "redirect",
                    context: createRequestContext("/posts/123/"),
                    expectedStatus: HttpStatus.PERMANENT_REDIRECT,
                },
            ] as const;

            for (const scenario of scenarios)
            {
                const response = await httpKernel.handle(scenario.context);

                expect(response.status).toBe(scenario.expectedStatus);
                expect(readTrail(scenario.context)).toEqual([
                    "global-before",
                    "first-global-after",
                ]);
            }
        });

        test("short-circuits route execution when global middleware returns early", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = new HttpKernel(router, middlewareGlobalRegistry);

            middlewareGlobalRegistry.registerBeforeMiddleware(BlockingGlobalMiddleware);

            router.get("/private", (context) => {
                appendTrail(context, "handler");
                context.response.empty();
            });
            router.compile();

            const context = createRequestContext("/private");
            const response = await httpKernel.handle(context);

            expect(response.status).toBe(HttpStatus.UNAUTHORIZED);
            expect(await response.text()).toBe("Blocked by global middleware.");
            expect(readTrail(context)).toEqual([
                "blocked-global",
            ]);
        });

        test("converts thrown middleware errors into a 500 response", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = new HttpKernel(router, middlewareGlobalRegistry);
            const errorSpy = spyOn(console, "error").mockImplementation(() => undefined);

            router.get("/explode", (context) => {
                appendTrail(context, "handler");
                context.response.empty();
            }).middleware(ThrowingRouteMiddleware);
            router.compile();

            const context = createRequestContext("/explode");

            try
            {
                const response = await httpKernel.handle(context);

                expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
                expect(await response.text()).toBe("Internal Server Error");
                expect(readTrail(context)).toEqual([]);
            }
            finally
            {
                mock.restore();
            }
        });

        test("keeps route and global pipeline completion guards isolated per pipeline", async () => {
            const router = new Router();
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const httpKernel = new HttpKernel(router, middlewareGlobalRegistry);

            LeakingGlobalNextMiddleware.reset();
            LeakingRouteNextMiddleware.reset();

            middlewareGlobalRegistry.registerBeforeMiddleware(LeakingGlobalNextMiddleware);

            router.get("/leak", (context) => {
                context.response.empty();
            }).middleware(LeakingRouteNextMiddleware);
            router.compile();

            const context = createRequestContext("/leak");
            const response = await httpKernel.handle(context);

            expect(response.status).toBe(HttpStatus.NO_CONTENT);
            expect(LeakingGlobalNextMiddleware.leakedNext).not.toBeNull();
            expect(LeakingRouteNextMiddleware.leakedNext).not.toBeNull();

            await expect(LeakingGlobalNextMiddleware.leakedNext!()).rejects.toThrow(
                "Middleware called next() after the pipeline has already completed."
            );
            await expect(LeakingRouteNextMiddleware.leakedNext!()).rejects.toThrow(
                "Middleware called next() after the pipeline has already completed."
            );
        });
    });
});
