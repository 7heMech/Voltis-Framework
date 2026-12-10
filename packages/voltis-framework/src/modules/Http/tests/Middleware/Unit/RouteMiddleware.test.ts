import { describe, expect, test } from "bun:test";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { cloneRouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Helpers/cloneRouteMiddlewareDefinition";
import { createEmptyRouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Helpers/createEmptyRouteMiddlewareDefinition";
import { isRouteMiddlewareKey } from "@voltis/modules/Http/Routing/Helpers/isRouteMiddlewareKey";
import { asResolvedMiddlewareReference } from "@voltis/modules/Http/Routing/Helpers/asResolvedMiddlewareReference";
import { asResolvedMiddlewareIdentity } from "@voltis/modules/Http/Routing/Helpers/asResolvedMiddlewareIdentity";
import { UnresolvedMiddlewareKeyLocation } from "@voltis/modules/Http/Routing/Enums/UnresolvedMiddlewareKeyLocation";
import { UnresolvedMiddlewareKeyError } from "@voltis/modules/Http/Routing/Errors/UnresolvedMiddlewareKeyError";
import { defineMiddlewareGroups } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import { defineMiddlewareAliases } from "@voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";

class ExampleMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

const TestGroup = defineMiddlewareGroups("Web");
const TestAlias = defineMiddlewareAliases("Auth");

describe("RouteMiddleware", () => {
    describe("createEmptyRouteMiddlewareDefinition", () => {
        test("returns fresh empty arrays for each call", () => {
            const firstDefinition = createEmptyRouteMiddlewareDefinition();
            const secondDefinition = createEmptyRouteMiddlewareDefinition();

            firstDefinition.before.push(ExampleMiddleware);

            expect(firstDefinition.before).toEqual([ExampleMiddleware]);
            expect(secondDefinition.before).toEqual([]);
            expect(secondDefinition.after).toEqual([]);
            expect(secondDefinition.excluded).toEqual([]);
        });
    });

    describe("cloneRouteMiddlewareDefinition", () => {
        test("clones middleware arrays without sharing references", () => {
            const plainObjectMiddleware = {
                handle: function(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                },
            };

            const originalDefinition = {
                before: [ExampleMiddleware],
                after: [plainObjectMiddleware],
                excluded: [plainObjectMiddleware],
            };

            const clonedDefinition = cloneRouteMiddlewareDefinition(originalDefinition);

            clonedDefinition.before.push(plainObjectMiddleware);
            clonedDefinition.after.push(ExampleMiddleware);
            clonedDefinition.excluded.push(ExampleMiddleware);

            expect(originalDefinition.before).toEqual([ExampleMiddleware]);
            expect(originalDefinition.after).toEqual([plainObjectMiddleware]);
            expect(originalDefinition.excluded).toEqual([plainObjectMiddleware]);
            expect(clonedDefinition.before).toEqual([ExampleMiddleware, plainObjectMiddleware]);
            expect(clonedDefinition.after).toEqual([plainObjectMiddleware, ExampleMiddleware]);
            expect(clonedDefinition.excluded).toEqual([plainObjectMiddleware, ExampleMiddleware]);
        });

        test("clones before/after arrays that contain group and alias keys", () => {
            const definition = {
                before: [TestGroup.Web, ExampleMiddleware],
                after: [TestAlias.Auth],
                excluded: [],
            };

            const cloned = cloneRouteMiddlewareDefinition(definition);

            cloned.before.push(TestAlias.Auth);

            expect(definition.before).toEqual([TestGroup.Web, ExampleMiddleware]);
            expect(cloned.before).toEqual([TestGroup.Web, ExampleMiddleware, TestAlias.Auth]);
        });
    });

    describe("isRouteMiddlewareKey", () => {
        test("returns true for a MiddlewareGroupKey (branded string)", () => {
            expect(isRouteMiddlewareKey(TestGroup.Web)).toBe(true);
        });

        test("returns true for a MiddlewareAliasKey (branded string)", () => {
            expect(isRouteMiddlewareKey(TestAlias.Auth)).toBe(true);
        });

        test("returns false for a middleware class reference (function)", () => {
            expect(isRouteMiddlewareKey(ExampleMiddleware)).toBe(false);
        });

        test("returns false for a middleware object instance", () => {
            const instance = new ExampleMiddleware();
            expect(isRouteMiddlewareKey(instance)).toBe(false);
        });
    });

    describe("asResolvedMiddlewareReference", () => {
        test("returns the class reference unchanged for a middleware class", () => {
            expect(asResolvedMiddlewareReference(ExampleMiddleware)).toBe(ExampleMiddleware);
        });

        test("returns the instance unchanged for a middleware object instance", () => {
            const instance = new ExampleMiddleware();
            expect(asResolvedMiddlewareReference(instance)).toBe(instance);
        });

        test("throws a typed UnresolvedMiddlewareKeyError — not a bare Error — for a group key string", () => {
            let thrown: unknown = null;

            try
            {
                asResolvedMiddlewareReference(TestGroup.Web);
            }
            catch (error)
            {
                thrown = error;
            }

            expect(thrown).toBeInstanceOf(UnresolvedMiddlewareKeyError);

            if (thrown instanceof UnresolvedMiddlewareKeyError)
            {
                expect(thrown.middlewareKey).toBe("Web");
                expect(thrown.location).toBe(UnresolvedMiddlewareKeyLocation.ROUTE_STACK);
                expect(thrown.code).toBe("http-unresolved-middleware-key");
                expect(thrown.name).toBe("UnresolvedMiddlewareKeyError");
            }
        });

        test("throws a clear error when called with an alias key string (unresolved)", () => {
            expect(() => {
                asResolvedMiddlewareReference(TestAlias.Auth);
            }).toThrow(`Unresolved middleware key "Auth" encountered in route middleware stack`);
        });

        test("error message directs the developer to call Router.compile()", () => {
            expect(() => {
                asResolvedMiddlewareReference(TestGroup.Web);
            }).toThrow("Router.compile() must be called before dispatching routes");
        });
    });

    describe("asResolvedMiddlewareIdentity", () => {
        test("returns the class reference unchanged for a middleware class", () => {
            expect(asResolvedMiddlewareIdentity(ExampleMiddleware)).toBe(ExampleMiddleware);
        });

        test("returns the instance unchanged for a middleware object instance", () => {
            const instance = new ExampleMiddleware();
            expect(asResolvedMiddlewareIdentity(instance)).toBe(instance);
        });

        test("throws a typed UnresolvedMiddlewareKeyError naming the excluded list, not the route stack", () => {
            let thrown: unknown = null;

            try
            {
                asResolvedMiddlewareIdentity(TestGroup.Web);
            }
            catch (error)
            {
                thrown = error;
            }

            expect(thrown).toBeInstanceOf(UnresolvedMiddlewareKeyError);

            if (thrown instanceof UnresolvedMiddlewareKeyError)
            {
                expect(thrown.middlewareKey).toBe("Web");
                expect(thrown.location).toBe(UnresolvedMiddlewareKeyLocation.EXCLUDED_LIST);
                expect(thrown.message).not.toContain(UnresolvedMiddlewareKeyLocation.ROUTE_STACK);
            }
        });

        test("throws a clear error when called with an alias key string (unresolved)", () => {
            expect(() => {
                asResolvedMiddlewareIdentity(TestAlias.Auth);
            }).toThrow(`Unresolved middleware key "Auth" encountered in excluded middleware list`);
        });

        test("error message directs the developer to call Router.compile()", () => {
            expect(() => {
                asResolvedMiddlewareIdentity(TestAlias.Auth);
            }).toThrow("Router.compile() must be called before dispatching routes");
        });
    });
});
