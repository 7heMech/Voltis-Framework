import { describe, expect, test } from "bun:test";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import type { MiddlewareReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";

class FirstMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

class SecondMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

class ThirdMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

class FourthMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

class DuplicateIdentityMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

function createPlainObjectMiddleware(): MiddlewareReference
{
    return {
        handle: function(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
        {
            return next();
        },
    };
}

describe("MiddlewareGlobalRegistry", () => {
    describe("registration", () => {
        test("stores before and after middleware in registration order", () => {
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();

            middlewareGlobalRegistry.registerBeforeMiddleware(FirstMiddleware, SecondMiddleware);
            middlewareGlobalRegistry.registerAfterMiddleware(ThirdMiddleware, FourthMiddleware);

            expect(middlewareGlobalRegistry.beforeMiddleware).toEqual([
                FirstMiddleware,
                SecondMiddleware,
            ]);
            expect(middlewareGlobalRegistry.afterMiddleware).toEqual([
                ThirdMiddleware,
                FourthMiddleware,
            ]);
        });

        test("rejects duplicate class middleware registered in the same list", () => {
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();

            middlewareGlobalRegistry.registerBeforeMiddleware(DuplicateIdentityMiddleware);

            expect(() => {
                middlewareGlobalRegistry.registerBeforeMiddleware(DuplicateIdentityMiddleware);
            }).toThrow("Global middleware DuplicateIdentityMiddleware has already been registered");
        });

        test("rejects duplicate class middleware registered across before and after lists", () => {
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();

            middlewareGlobalRegistry.registerBeforeMiddleware(DuplicateIdentityMiddleware);

            expect(() => {
                middlewareGlobalRegistry.registerAfterMiddleware(DuplicateIdentityMiddleware);
            }).toThrow("Global middleware DuplicateIdentityMiddleware has already been registered");
        });

        test("rejects class-based middleware instances that share the same class identity", () => {
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();

            middlewareGlobalRegistry.registerBeforeMiddleware(new DuplicateIdentityMiddleware());

            expect(() => {
                middlewareGlobalRegistry.registerAfterMiddleware(DuplicateIdentityMiddleware);
            }).toThrow("Global middleware DuplicateIdentityMiddleware has already been registered");
        });

        test("rejects registering the same plain object middleware instance twice", () => {
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const plainObjectMiddleware = createPlainObjectMiddleware();

            middlewareGlobalRegistry.registerBeforeMiddleware(plainObjectMiddleware);

            expect(() => {
                middlewareGlobalRegistry.registerAfterMiddleware(plainObjectMiddleware);
            }).toThrow("Global middleware the provided middleware instance has already been registered");
        });

        test("allows distinct plain object middleware instances", () => {
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
            const firstPlainObjectMiddleware = createPlainObjectMiddleware();
            const secondPlainObjectMiddleware = createPlainObjectMiddleware();

            middlewareGlobalRegistry.registerBeforeMiddleware(firstPlainObjectMiddleware);
            middlewareGlobalRegistry.registerAfterMiddleware(secondPlainObjectMiddleware);

            expect(middlewareGlobalRegistry.beforeMiddleware).toEqual([firstPlainObjectMiddleware]);
            expect(middlewareGlobalRegistry.afterMiddleware).toEqual([secondPlainObjectMiddleware]);
        });
    });

    describe("naming the middleware in the duplicate-registration error", () => {
        test("names a middleware class by its own static displayName when a minifier has mangled its class name", () => {
            class AuditMiddleware extends Middleware
            {
                public static readonly displayName = "AuditMiddleware";

                public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                }
            }

            // A minifier renames class identifiers but leaves string literals alone: the
            // bundled middleware reports a mangled `.name` such as `a`, and only its
            // displayName still reads as the class it was written as.
            Object.defineProperty(AuditMiddleware, "name", { value: "a" });
            expect(AuditMiddleware.name).toBe("a");

            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();

            middlewareGlobalRegistry.registerBeforeMiddleware(AuditMiddleware);

            expect(() => {
                middlewareGlobalRegistry.registerAfterMiddleware(AuditMiddleware);
            }).toThrow("Global middleware AuditMiddleware has already been registered");
        });

        test("names a middleware class without its own displayName by its class name, never by a displayName inherited from its base middleware", () => {
            // Statics are inherited, so every subclass can see the base's displayName;
            // only a displayName the middleware declares itself may name it.
            abstract class ApiMiddleware extends Middleware
            {
                public static readonly displayName = "ApiMiddleware";
            }

            class AuditMiddleware extends ApiMiddleware
            {
                public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                }
            }

            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();

            middlewareGlobalRegistry.registerBeforeMiddleware(AuditMiddleware);

            expect(() => {
                middlewareGlobalRegistry.registerAfterMiddleware(AuditMiddleware);
            }).toThrow("Global middleware AuditMiddleware has already been registered");
        });
    });

    describe("getter behaviour", () => {
        test("returns copies of the internal middleware arrays", () => {
            const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();

            middlewareGlobalRegistry.registerBeforeMiddleware(FirstMiddleware);
            middlewareGlobalRegistry.registerAfterMiddleware(SecondMiddleware);

            const beforeMiddleware = [...middlewareGlobalRegistry.beforeMiddleware] as MiddlewareReference[];
            const afterMiddleware = [...middlewareGlobalRegistry.afterMiddleware] as MiddlewareReference[];

            beforeMiddleware.pop();
            afterMiddleware.pop();

            expect(middlewareGlobalRegistry.beforeMiddleware).toEqual([FirstMiddleware]);
            expect(middlewareGlobalRegistry.afterMiddleware).toEqual([SecondMiddleware]);
        });
    });
});
