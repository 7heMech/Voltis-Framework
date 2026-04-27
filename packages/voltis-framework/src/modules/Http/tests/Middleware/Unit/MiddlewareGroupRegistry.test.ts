import { describe, expect, test } from "bun:test";
import { MiddlewareGroupRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGroupRegistry";
import { defineMiddlewareGroups } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";

class SessionMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse> { return next(); }
}

class CsrfMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse> { return next(); }
}

const TestGroup = defineMiddlewareGroups("Web", "Api");

describe("MiddlewareGroupRegistry", () => {
    describe("register", () => {
        test("stores a group definition that can be retrieved by key", () => {
            const registry = new MiddlewareGroupRegistry();

            registry.register(TestGroup.Web, [SessionMiddleware, CsrfMiddleware], "modules/App/AppModule.ts");

            expect(registry.get(TestGroup.Web)).toEqual([SessionMiddleware, CsrfMiddleware]);
        });

        test("throws when the same group key is registered a second time", () => {
            const registry = new MiddlewareGroupRegistry();

            registry.register(TestGroup.Web, [SessionMiddleware], "modules/App/AppModule.ts");

            expect(() => {
                registry.register(TestGroup.Web, [CsrfMiddleware], "modules/Auth/AuthModule.ts");
            }).toThrow(`Middleware group "Web" has already been registered`);
        });

        test("collision error message names both the original and duplicate source file paths", () => {
            const registry = new MiddlewareGroupRegistry();
            const firstSource = "modules/App/AppModule.ts";
            const secondSource = "modules/Auth/AuthModule.ts";

            registry.register(TestGroup.Web, [SessionMiddleware], firstSource);

            expect(() => {
                registry.register(TestGroup.Web, [CsrfMiddleware], secondSource);
            }).toThrow(firstSource);

            expect(() => {
                registry.register(TestGroup.Api, [CsrfMiddleware], firstSource);
                registry.register(TestGroup.Api, [SessionMiddleware], secondSource);
            }).toThrow(secondSource);
        });

        test("allows registering distinct group keys independently", () => {
            const registry = new MiddlewareGroupRegistry();

            registry.register(TestGroup.Web, [SessionMiddleware], "modules/App/AppModule.ts");
            registry.register(TestGroup.Api, [CsrfMiddleware], "modules/App/AppModule.ts");

            expect(registry.get(TestGroup.Web)).toEqual([SessionMiddleware]);
            expect(registry.get(TestGroup.Api)).toEqual([CsrfMiddleware]);
        });
    });

    describe("has", () => {
        test("returns true for a key that has been registered", () => {
            const registry = new MiddlewareGroupRegistry();
            registry.register(TestGroup.Web, [SessionMiddleware], "modules/App/AppModule.ts");

            expect(registry.has(TestGroup.Web)).toBe(true);
        });

        test("returns false for a key that has not been registered", () => {
            const registry = new MiddlewareGroupRegistry();

            expect(registry.has(TestGroup.Api)).toBe(false);
        });
    });

    describe("get", () => {
        test("returns the registered MiddlewareRouteReference array for a known key", () => {
            const registry = new MiddlewareGroupRegistry();
            registry.register(TestGroup.Web, [SessionMiddleware, CsrfMiddleware], "modules/App/AppModule.ts");

            const result = registry.get(TestGroup.Web);

            expect(result).toEqual([SessionMiddleware, CsrfMiddleware]);
        });

        test("returns undefined for a key that has not been registered", () => {
            const registry = new MiddlewareGroupRegistry();

            expect(registry.get(TestGroup.Web)).toBeUndefined();
        });
    });
});
