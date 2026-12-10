import { describe, expect, test } from "bun:test";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareContract } from "@voltis/modules/Http/Middleware/Contracts/MiddlewareContract";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import {
    isBoundMiddlewareReference,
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
                handle: function(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                },
            } satisfies MiddlewareContract;

            expect(isMiddlewareClass(plainObjectMiddleware)).toBe(false);
        });
    });

    describe("isBoundMiddlewareReference", () => {
        test("returns true for a BoundMiddlewareReference created by with()", () => {
            const boundRef = ExampleMiddleware.with();
            expect(isBoundMiddlewareReference(boundRef)).toBe(true);
        });

        test("returns false for a bare middleware class", () => {
            expect(isBoundMiddlewareReference(ExampleMiddleware)).toBe(false);
        });

        test("returns false for a middleware instance", () => {
            expect(isBoundMiddlewareReference(new ExampleMiddleware())).toBe(false);
        });

        test("returns false for a plain object middleware", () => {
            const plainObject = {
                handle: function(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                },
            } satisfies MiddlewareContract;

            expect(isBoundMiddlewareReference(plainObject)).toBe(false);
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
                handle: function(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                },
            } satisfies MiddlewareContract;

            expect(resolveMiddlewareIdentity(plainObjectMiddleware)).toBe(plainObjectMiddleware);
        });

        test("does not collapse unrelated plain object middleware instances to the same identity", () => {
            const firstPlainObjectMiddleware = {
                handle: function(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                },
            } satisfies MiddlewareContract;

            const secondPlainObjectMiddleware = {
                handle: function(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                },
            } satisfies MiddlewareContract;

            expect(resolveMiddlewareIdentity(firstPlainObjectMiddleware)).not.toBe(
                resolveMiddlewareIdentity(secondPlainObjectMiddleware)
            );
        });

        test("returns the underlying class for a BoundMiddlewareReference produced by with()", () => {
            const boundRef = ExampleMiddleware.with();
            expect(resolveMiddlewareIdentity(boundRef)).toBe(ExampleMiddleware);
        });

        test("BoundMiddlewareReference with params resolves to the same identity as the bare class", () => {
            class ParamMiddleware extends Middleware
            {
                public handle(_context: Context, next: MiddlewareNext, _limit: number = 60): Promise<HttpResponse>
                {
                    return next();
                }
            }

            expect(resolveMiddlewareIdentity(ParamMiddleware.with(100))).toBe(
                resolveMiddlewareIdentity(ParamMiddleware)
            );
        });
    });
});
