import { describe, expect, test } from "bun:test";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareContract } from "@voltis/modules/Http/Middleware/Contracts/MiddlewareContract";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import {
    isMiddlewareClass,
    resolveMiddlewareIdentity,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";

class ExampleMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

describe("MiddlewareReference", () => {
    describe("isMiddlewareClass", () => {
        test("returns true for class references", () => {
            expect(isMiddlewareClass(ExampleMiddleware)).toBe(true);
        });

        test("returns false for class instances", () => {
            expect(isMiddlewareClass(new ExampleMiddleware())).toBe(false);
        });

        test("returns false for plain object middleware", () => {
            const plainObjectMiddleware = {
                handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                },
            } satisfies MiddlewareContract;

            expect(isMiddlewareClass(plainObjectMiddleware)).toBe(false);
        });
    });

    describe("resolveMiddlewareIdentity", () => {
        test("returns the same class reference for middleware classes", () => {
            expect(resolveMiddlewareIdentity(ExampleMiddleware)).toBe(ExampleMiddleware);
        });

        test("returns the class constructor for class-based middleware instances", () => {
            const middlewareInstance = new ExampleMiddleware();

            expect(resolveMiddlewareIdentity(middlewareInstance)).toBe(ExampleMiddleware);
        });

        test("returns the same plain object middleware instance", () => {
            const plainObjectMiddleware = {
                handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                },
            } satisfies MiddlewareContract;

            expect(resolveMiddlewareIdentity(plainObjectMiddleware)).toBe(plainObjectMiddleware);
        });

        test("does not collapse unrelated plain object middleware instances to the same identity", () => {
            const firstPlainObjectMiddleware = {
                handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                },
            } satisfies MiddlewareContract;

            const secondPlainObjectMiddleware = {
                handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                },
            } satisfies MiddlewareContract;

            expect(resolveMiddlewareIdentity(firstPlainObjectMiddleware)).not.toBe(
                resolveMiddlewareIdentity(secondPlainObjectMiddleware)
            );
        });
    });
});
