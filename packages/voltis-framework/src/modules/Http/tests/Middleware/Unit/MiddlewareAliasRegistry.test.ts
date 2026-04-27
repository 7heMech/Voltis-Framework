import { describe, expect, test } from "bun:test";
import { MiddlewareAliasRegistry } from "@voltis/modules/Http/Middleware/MiddlewareAliasRegistry";
import { defineMiddlewareAliases } from "@voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";

class AuthMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse> { return next(); }
}

class ThrottleMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse> { return next(); }
}

const TestAlias = defineMiddlewareAliases("Auth", "Throttle");

describe("MiddlewareAliasRegistry", () => {
    describe("register", () => {
        test("stores an alias that can be retrieved by key", () => {
            const registry = new MiddlewareAliasRegistry();

            registry.register(TestAlias.Auth, AuthMiddleware, "modules/Auth/AuthModule.ts");

            expect(registry.get(TestAlias.Auth)).toBe(AuthMiddleware);
        });

        test("throws when the same alias key is registered a second time", () => {
            const registry = new MiddlewareAliasRegistry();

            registry.register(TestAlias.Auth, AuthMiddleware, "modules/Auth/AuthModule.ts");

            expect(() => {
                registry.register(TestAlias.Auth, ThrottleMiddleware, "modules/Api/ApiModule.ts");
            }).toThrow(`Middleware alias "Auth" has already been registered`);
        });

        test("collision error message names both the original and duplicate source file paths", () => {
            const registry = new MiddlewareAliasRegistry();
            const firstSource = "modules/Auth/AuthModule.ts";
            const secondSource = "modules/Api/ApiModule.ts";

            registry.register(TestAlias.Auth, AuthMiddleware, firstSource);

            let caught: Error | null = null;

            try
            {
                registry.register(TestAlias.Auth, ThrottleMiddleware, secondSource);
            }
            catch (error)
            {
                caught = error as Error;
            }

            expect(caught).not.toBeNull();
            expect(caught!.message).toContain(firstSource);
            expect(caught!.message).toContain(secondSource);
        });

        test("allows registering distinct alias keys independently", () => {
            const registry = new MiddlewareAliasRegistry();

            registry.register(TestAlias.Auth, AuthMiddleware, "modules/Auth/AuthModule.ts");
            registry.register(TestAlias.Throttle, ThrottleMiddleware, "modules/Auth/AuthModule.ts");

            expect(registry.get(TestAlias.Auth)).toBe(AuthMiddleware);
            expect(registry.get(TestAlias.Throttle)).toBe(ThrottleMiddleware);
        });
    });

    describe("has", () => {
        test("returns true for a key that has been registered", () => {
            const registry = new MiddlewareAliasRegistry();
            registry.register(TestAlias.Auth, AuthMiddleware, "modules/Auth/AuthModule.ts");

            expect(registry.has(TestAlias.Auth)).toBe(true);
        });

        test("returns false for a key that has not been registered", () => {
            const registry = new MiddlewareAliasRegistry();

            expect(registry.has(TestAlias.Throttle)).toBe(false);
        });
    });

    describe("get", () => {
        test("returns the registered MiddlewareReference for a known key", () => {
            const registry = new MiddlewareAliasRegistry();
            registry.register(TestAlias.Auth, AuthMiddleware, "modules/Auth/AuthModule.ts");

            expect(registry.get(TestAlias.Auth)).toBe(AuthMiddleware);
        });

        test("returns undefined for a key that has not been registered", () => {
            const registry = new MiddlewareAliasRegistry();

            expect(registry.get(TestAlias.Auth)).toBeUndefined();
        });
    });
});
