import { describe, expect, test } from "bun:test";
import { Context } from "@voltis/modules/Http/Context";
import type { MiddlewareContract } from "@voltis/modules/Http/Middleware/Contracts/MiddlewareContract";
import { MiddlewareResolver } from "@voltis/modules/Http/Middleware/MiddlewareResolver";
import { MiddlewareRunner } from "@voltis/modules/Http/Middleware/MiddlewareRunner";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";

class TrackingMiddlewareResolver extends MiddlewareResolver
{
    public resolveCallCount: number = 0;

    public override resolve(middlewareReference: MiddlewareContract): MiddlewareContract
    {
        this.resolveCallCount++;
        return super.resolve(middlewareReference);
    }
}

function createRequestContext(path: string = "/middleware"): Context
{
    return Context.create(new Request(`https://voltis.test${path}`));
}

function appendTrail(context: Context, label: string): void
{
    const trail = context.get<string[]>("trail") ?? [];
    trail.push(label);
    context.set("trail", trail);
}

function readTrail(context: Context): string[]
{
    return context.get<string[]>("trail") ?? [];
}

describe("MiddlewareRunner", () => {
    describe("run", () => {
        test("short-circuits directly to the destination when the stack is empty", async () => {
            const middlewareResolver = new TrackingMiddlewareResolver();
            const middlewareRunner = new MiddlewareRunner(middlewareResolver);
            const context = createRequestContext();
            let destinationCallCount = 0;

            await middlewareRunner.run(context, [], async () => {
                destinationCallCount++;
            });

            expect(destinationCallCount).toBe(1);
            expect(middlewareResolver.resolveCallCount).toBe(0);
        });

        test("executes middleware in onion order around the destination", async () => {
            const middlewareRunner = new MiddlewareRunner(new MiddlewareResolver());
            const context = createRequestContext();

            const firstMiddleware = {
                async handle(middlewareContext: Context, next: MiddlewareNext): Promise<void>
                {
                    appendTrail(middlewareContext, "first-before");
                    await next();
                    appendTrail(middlewareContext, "first-after");
                },
            } satisfies MiddlewareContract;

            const secondMiddleware = {
                async handle(middlewareContext: Context, next: MiddlewareNext): Promise<void>
                {
                    appendTrail(middlewareContext, "second-before");
                    await next();
                    appendTrail(middlewareContext, "second-after");
                },
            } satisfies MiddlewareContract;

            await middlewareRunner.run(context, [firstMiddleware, secondMiddleware], async () => {
                appendTrail(context, "destination");
            });

            expect(readTrail(context)).toEqual([
                "first-before",
                "second-before",
                "destination",
                "second-after",
                "first-after",
            ]);
        });

        test("supports middleware that returns the next promise without async/await", async () => {
            const middlewareRunner = new MiddlewareRunner(new MiddlewareResolver());
            const context = createRequestContext();

            const middleware = {
                handle(middlewareContext: Context, next: MiddlewareNext): Promise<void>
                {
                    appendTrail(middlewareContext, "before");

                    return next().then(() => {
                        appendTrail(middlewareContext, "after");
                    });
                },
            } satisfies MiddlewareContract;

            await middlewareRunner.run(context, [middleware], async () => {
                appendTrail(context, "destination");
            });

            expect(readTrail(context)).toEqual([
                "before",
                "destination",
                "after",
            ]);
        });

        test("allows middleware to short-circuit by not calling next()", async () => {
            const middlewareRunner = new MiddlewareRunner(new MiddlewareResolver());
            const context = createRequestContext();
            let destinationCalled = false;

            const blockingMiddleware = {
                handle(middlewareContext: Context): void
                {
                    appendTrail(middlewareContext, "blocked");
                },
            } satisfies MiddlewareContract;

            await middlewareRunner.run(context, [blockingMiddleware], async () => {
                destinationCalled = true;
            });

            expect(destinationCalled).toBe(false);
            expect(readTrail(context)).toEqual(["blocked"]);
        });

        test("throws when middleware calls next() multiple times", async () => {
            const middlewareRunner = new MiddlewareRunner(new MiddlewareResolver());
            const context = createRequestContext();

            const invalidMiddleware = {
                async handle(_context: Context, next: MiddlewareNext): Promise<void>
                {
                    await next();
                    await next();
                },
            } satisfies MiddlewareContract;

            await expect(middlewareRunner.run(context, [invalidMiddleware], async () => {
                return undefined;
            })).rejects.toThrow("Middleware cannot call next() multiple times within the same pipeline.");
        });

        test("throws when a leaked next() callback is called after the pipeline completes", async () => {
            const middlewareRunner = new MiddlewareRunner(new MiddlewareResolver());
            const context = createRequestContext();
            let leakedNext: MiddlewareNext | null = null;

            const leakingMiddleware = {
                async handle(_context: Context, next: MiddlewareNext): Promise<void>
                {
                    leakedNext = next;
                    await next();
                },
            } satisfies MiddlewareContract;

            await middlewareRunner.run(context, [leakingMiddleware], async () => {
                appendTrail(context, "destination");
            });

            expect(leakedNext).not.toBeNull();

            await expect(leakedNext!()).rejects.toThrow(
                "Middleware called next() after the pipeline has already completed."
            );
        });
    });
});
