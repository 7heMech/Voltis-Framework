import { describe, expect, test } from "bun:test";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import {
    RouteMiddlewareConfigurator,
    type RouteMutationGuard,
} from "@voltis/modules/Http/Routing/Internal/RouteMiddlewareConfigurator";
import { RouteCorsMode } from "@voltis/modules/Http/Cors/Enums/RouteCorsMode";
import { createInheritedRouteCorsDefinition } from "@voltis/modules/Http/Cors/Helpers/createInheritedRouteCorsDefinition";
import { createInheritedRouteSecurityHeadersDefinition } from "@voltis/modules/Http/SecurityHeaders/Helpers/createInheritedRouteSecurityHeadersDefinition";
import { RouteSecurityHeadersMode } from "@voltis/modules/Http/SecurityHeaders/Enums/RouteSecurityHeadersMode";
import { createInheritedRouteBodyLimit } from "@voltis/modules/Http/Routing/Helpers/createInheritedRouteBodyLimit";
import { createEmptyRouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Helpers/createEmptyRouteMiddlewareDefinition";
import { createEmptyRouteInputTransformsDefinition } from "@voltis/modules/Http/Routing/Helpers/createEmptyRouteInputTransformsDefinition";
import { defineMiddlewareGroups } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import { defineMiddlewareAliases } from "@voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";
import { MediaType } from "@voltis/modules/Http/Enums/MediaType";

class ExampleMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

const TestGroup = defineMiddlewareGroups("Web", "Api");
const TestAlias = defineMiddlewareAliases("Auth", "Throttle");

class TestRouteMiddlewareConfigurator extends RouteMiddlewareConfigurator
{
    public constructor(routeMutationGuard: RouteMutationGuard)
    {
        super({
            middleware: createEmptyRouteMiddlewareDefinition(),
            inputTransforms: createEmptyRouteInputTransformsDefinition(),
            cors: createInheritedRouteCorsDefinition(),
            securityHeaders: createInheritedRouteSecurityHeadersDefinition(),
            produces: [],
            bodyLimit: createInheritedRouteBodyLimit(),
            mutationGuard: routeMutationGuard,
        });
    }

    public get middlewareDefinition()
    {
        return this.routeMiddlewareDefinition;
    }

    public get corsDefinition()
    {
        return this.routeCorsDefinition;
    }

    public get securityHeadersDefinition()
    {
        return this.routeSecurityHeadersDefinition;
    }

    public get producesDefinition()
    {
        return this.routeProduces;
    }
}

describe("RouteMiddlewareConfigurator", () => {
    describe("fluent middleware mutation methods", () => {
        test("middleware() adds references to the before stack and calls the mutation guard", () => {
            let mutationGuardCallCount = 0;
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                mutationGuardCallCount++;
            });

            configurator.middleware(ExampleMiddleware);

            expect(mutationGuardCallCount).toBe(1);
            expect(configurator.middlewareDefinition.before).toEqual([ExampleMiddleware]);
        });

        test("middleware() accepts and stores a MiddlewareGroupKey alongside class references", () => {
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.middleware(TestGroup.Web, ExampleMiddleware);

            // The group key is stored as-is (a branded string) — expansion happens later at compile.
            expect(configurator.middlewareDefinition.before).toEqual([TestGroup.Web, ExampleMiddleware]);
            expect(configurator.middlewareDefinition.before[0] as string).toBe("Web");
        });

        test("middleware() accepts and stores a MiddlewareAliasKey", () => {
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.middleware(TestAlias.Auth);

            expect(configurator.middlewareDefinition.before).toEqual([TestAlias.Auth]);
            expect(configurator.middlewareDefinition.before[0] as string).toBe("Auth");
        });

        test("afterMiddleware() adds references to the after stack and calls the mutation guard", () => {
            let mutationGuardCallCount = 0;
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                mutationGuardCallCount++;
            });

            configurator.afterMiddleware(ExampleMiddleware);

            expect(mutationGuardCallCount).toBe(1);
            expect(configurator.middlewareDefinition.after).toEqual([ExampleMiddleware]);
        });

        test("withoutMiddleware() stores resolved identities for direct class references", () => {
            let mutationGuardCallCount = 0;
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                mutationGuardCallCount++;
            });
            const plainObjectMiddleware = {
                handle: function(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                },
            };

            configurator.withoutMiddleware(new ExampleMiddleware(), plainObjectMiddleware);

            expect(mutationGuardCallCount).toBe(1);
            expect(configurator.middlewareDefinition.excluded).toHaveLength(2);
            expect(configurator.middlewareDefinition.excluded[0]).toBe(ExampleMiddleware);
            expect(configurator.middlewareDefinition.excluded[1]).toBe(plainObjectMiddleware);
        });

        test("withoutMiddleware() stores a MiddlewareGroupKey as-is without resolving identity", () => {
            // Group keys cannot be resolved to identities at registration time — only at compile.
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.withoutMiddleware(TestGroup.Web);

            expect(configurator.middlewareDefinition.excluded).toEqual([TestGroup.Web]);
            expect(configurator.middlewareDefinition.excluded[0] as string).toBe("Web");
        });

        test("withoutMiddleware() stores a MiddlewareAliasKey as-is without resolving identity", () => {
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.withoutMiddleware(TestAlias.Auth);

            expect(configurator.middlewareDefinition.excluded).toEqual([TestAlias.Auth]);
            expect(configurator.middlewareDefinition.excluded[0] as string).toBe("Auth");
        });

        test("withoutMiddleware() handles a mix of class references and group/alias keys in one call", () => {
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.withoutMiddleware(ExampleMiddleware, TestGroup.Web, TestAlias.Auth);

            // Direct class reference is identity-resolved; keys are stored as strings.
            expect(configurator.middlewareDefinition.excluded).toHaveLength(3);
            expect(configurator.middlewareDefinition.excluded[0]).toBe(ExampleMiddleware);
            expect(configurator.middlewareDefinition.excluded[1] as string).toBe("Web");
            expect(configurator.middlewareDefinition.excluded[2] as string).toBe("Auth");
        });

        test("stops mutation when the route mutation guard throws", () => {
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                throw new Error("Routes are frozen.");
            });

            expect(() => {
                configurator.middleware(ExampleMiddleware);
            }).toThrow("Routes are frozen.");
            expect(configurator.middlewareDefinition.before).toEqual([]);
        });

        test("cors() stores a configured route CORS policy and calls the mutation guard", () => {
            let mutationGuardCallCount = 0;
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                mutationGuardCallCount++;
            });

            configurator.cors({
                origins: ["http://frontend.voltis.test"],
                methods: ["GET"],
            });

            expect(mutationGuardCallCount).toBe(1);
            expect(configurator.corsDefinition.mode).toBe(RouteCorsMode.CONFIGURED);
            expect(configurator.corsDefinition.config).not.toBeNull();
        });

        test("cors() refuses a route policy that allows the 'null' origin with credentials, as the global policy does", () => {
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            expect(() => {
                configurator.cors({
                    origins: ["null"],
                    credentials: true,
                });
            }).toThrow("CORS cannot enable credentials while allowing the 'null' origin");
        });

        test("withoutCors() disables inherited CORS and calls the mutation guard", () => {
            let mutationGuardCallCount = 0;
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                mutationGuardCallCount++;
            });

            configurator.withoutCors();

            expect(mutationGuardCallCount).toBe(1);
            expect(configurator.corsDefinition.mode).toBe(RouteCorsMode.DISABLED);
            expect(configurator.corsDefinition.config).toBeNull();
        });
    });

    describe("produces() content-negotiation declaration", () => {
        test("appends declared media types to the produces list and returns the same configurator for chaining", () => {
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            // produces() must be chainable like middleware()/cors(), so the
            // fluent route-builder syntax `router.get(...).produces(...).cors(...)`
            // composes without breaking the chain.
            const returned = configurator.produces(MediaType.Json);

            expect(returned).toBe(configurator);
            expect(configurator.producesDefinition).toEqual([MediaType.Json]);
        });

        test("appends every media type passed in a single variadic call, preserving argument order", () => {
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.produces(MediaType.Json, MediaType.Xml, MediaType.Html);

            expect(configurator.producesDefinition).toEqual([
                MediaType.Json,
                MediaType.Xml,
                MediaType.Html,
            ]);
        });

        test("calls the route mutation guard exactly once per produces() invocation, like middleware() does", () => {
            let mutationGuardCallCount = 0;
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                mutationGuardCallCount++;
            });

            configurator.produces(MediaType.Json);

            expect(mutationGuardCallCount).toBe(1);
        });

        test("accumulates media types across multiple produces() calls in call order rather than replacing them", () => {
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.produces(MediaType.Json);
            configurator.produces(MediaType.Xml, MediaType.Html);

            // Each call appends; a later call never resets earlier declarations —
            // this mirrors how middleware().before accumulates.
            expect(configurator.producesDefinition).toEqual([
                MediaType.Json,
                MediaType.Xml,
                MediaType.Html,
            ]);
        });

        test("Regression: a throwing mutation guard prevents the produces list from being mutated", () => {
            // The guard fires before the push, so when the router is frozen
            // (guard throws) the media type must never reach the backing array.
            // This pins the guard-before-mutation ordering for produces() the
            // same way it is pinned for middleware().
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                throw new Error("Routes are frozen.");
            });

            expect(() => {
                configurator.produces(MediaType.Json);
            }).toThrow("Routes are frozen.");
            expect(configurator.producesDefinition).toEqual([]);
        });

        test("treats an empty variadic produces() call as a no-op that still consults the mutation guard", () => {
            // Edge case: produces() with no arguments. The guard must still run
            // (it is the frozen-route gate), but nothing is appended.
            let mutationGuardCallCount = 0;
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                mutationGuardCallCount++;
            });

            const returned = configurator.produces();

            expect(returned).toBe(configurator);
            expect(mutationGuardCallCount).toBe(1);
            expect(configurator.producesDefinition).toEqual([]);
        });

        test("stores arbitrary registered media-type strings verbatim, not only MediaType enum members", () => {
            // The signature accepts any string; produces() must not normalise,
            // validate, or coerce — it stores exactly what the caller passes so
            // bespoke registered media types survive to the negotiation gate.
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.produces("application/vnd.voltis.v2+json");

            expect(configurator.producesDefinition).toEqual(["application/vnd.voltis.v2+json"]);
        });

        test("appends an empty-string media type verbatim rather than silently dropping the falsy entry", () => {
            // String-domain edge case: "" is falsy, so a future guard that
            // skipped blank entries (e.g. `if (type) push(type)`) would silently
            // swallow it. produces() is a thin append with no filtering — the
            // empty string must reach the backing array untouched, and the count
            // must reflect it.
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.produces("", MediaType.Json);

            expect(configurator.producesDefinition).toEqual(["", MediaType.Json]);
        });

        test("stores a media-type string containing Accept-header delimiters verbatim without splitting on them", () => {
            // String-domain edge case: a comma is the delimiter between entries
            // in a real Accept header. produces() does no parsing, so a single
            // argument that happens to contain a comma is one entry, never split
            // into two — pinning that the configurator stays a pure append.
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.produces("application/json, text/html");

            expect(configurator.producesDefinition).toEqual(["application/json, text/html"]);
        });

        test("retains duplicate media types as separate entries without de-duplicating them", () => {
            // Edge case: the configurator is a thin append; de-duplication is not
            // its responsibility. Pinning this guards against a future change that
            // silently collapses duplicates and surprises a caller relying on the
            // raw declared order/count.
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.produces(MediaType.Json);
            configurator.produces(MediaType.Json);

            expect(configurator.producesDefinition).toEqual([MediaType.Json, MediaType.Json]);
        });
    });

    describe(".withoutSecurityHeaders() security-header opt-out", () => {
        test("a fresh configurator starts in the INHERIT mode — stamping the configured defaults is the default stance", () => {
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            expect(configurator.securityHeadersDefinition.mode).toBe(RouteSecurityHeadersMode.INHERIT);
        });

        test("flips the definition's mode from INHERIT to DISABLED and calls the mutation guard exactly once", () => {
            let mutationGuardCallCount = 0;
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                mutationGuardCallCount++;
            });

            configurator.withoutSecurityHeaders();

            expect(mutationGuardCallCount).toBe(1);
            expect(configurator.securityHeadersDefinition.mode).toBe(RouteSecurityHeadersMode.DISABLED);
        });

        test("returns the same configurator for chaining, like the other fluent configurators", () => {
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            const returned = configurator.withoutSecurityHeaders();

            expect(returned).toBe(configurator);
        });

        test("a repeated call keeps the mode DISABLED and still consults the mutation guard per invocation", () => {
            // The opt-out is a scalar flip, not an accumulator — a second call
            // is a harmless no-op for the mode, but every call is still a
            // mutation attempt and must pass the frozen-route gate.
            let mutationGuardCallCount = 0;
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                mutationGuardCallCount++;
            });

            configurator.withoutSecurityHeaders();
            configurator.withoutSecurityHeaders();

            expect(mutationGuardCallCount).toBe(2);
            expect(configurator.securityHeadersDefinition.mode).toBe(RouteSecurityHeadersMode.DISABLED);
        });

        test("Regression: a throwing mutation guard prevents the opt-out — the mode stays INHERIT", () => {
            // The guard fires before the mode flip, so when the router is
            // frozen (guard throws) the definition must still stamp defaults —
            // the same guard-before-mutation ordering pinned for middleware()
            // and produces().
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                throw new Error("Routes are frozen.");
            });

            expect(() => {
                configurator.withoutSecurityHeaders();
            }).toThrow("Routes are frozen.");
            expect(configurator.securityHeadersDefinition.mode).toBe(RouteSecurityHeadersMode.INHERIT);
        });
    });
});
