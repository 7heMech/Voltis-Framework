import { describe, expect, test } from "bun:test";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareContract } from "@voltis/modules/Http/Middleware/Contracts/MiddlewareContract";
import { MiddlewareResolver } from "@voltis/modules/Http/Middleware/MiddlewareResolver";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import type { MiddlewareReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";

class ExampleMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

describe("MiddlewareResolver", () => {
    describe("resolve", () => {
        test("constructs a new middleware instance from a class reference", () => {
            const middlewareResolver = new MiddlewareResolver();

            const resolvedMiddleware = middlewareResolver.resolve(ExampleMiddleware);

            expect(resolvedMiddleware).toBeInstanceOf(ExampleMiddleware);
        });

        test("returns the same class-based middleware instance when one is provided", () => {
            const middlewareResolver = new MiddlewareResolver();
            const middlewareInstance = new ExampleMiddleware();

            expect(middlewareResolver.resolve(middlewareInstance)).toBe(middlewareInstance);
        });

        test("returns the same plain object middleware instance when one is provided", () => {
            const middlewareResolver = new MiddlewareResolver();
            const plainObjectMiddleware = {
                handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                },
            } satisfies MiddlewareContract;

            expect(middlewareResolver.resolve(plainObjectMiddleware)).toBe(plainObjectMiddleware);
        });

        test("rejects null middleware references", () => {
            const middlewareResolver = new MiddlewareResolver();

            expect(() => {
                middlewareResolver.resolve(null as unknown as MiddlewareReference);
            }).toThrow("Middleware must be a class constructor or an object instance with a handle() method.");
        });

        test("rejects primitive middleware references", () => {
            const middlewareResolver = new MiddlewareResolver();

            expect(() => {
                middlewareResolver.resolve("middleware" as unknown as MiddlewareReference);
            }).toThrow("Middleware must be a class constructor or an object instance with a handle() method.");
        });

        test("rejects objects without a handle method", () => {
            const middlewareResolver = new MiddlewareResolver();

            expect(() => {
                middlewareResolver.resolve({} as unknown as MiddlewareReference);
            }).toThrow("Middleware must be a class constructor or an object instance with a handle() method.");
        });
    });
});
