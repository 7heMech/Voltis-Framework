import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { MediaType } from "@voltis/modules/Http/Enums/MediaType";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { RouteGroupRegistrar } from "@voltis/modules/Http/Routing/RouteGroupRegistrar";
import type { RouteDefinitionMetadata } from "@voltis/modules/Http/Routing/Types/RouteDefinition";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

type CapturedRegistration = {
    method: HttpMethod;
    path: string;
    metadata: RouteDefinitionMetadata;
};

const noopHandler: RouteHandler = () => new HttpResponse();

function createTrackingRegistrar(): {
    registrar: (method: HttpMethod, path: string, handler: RouteHandler, metadata: RouteDefinitionMetadata) => void;
    registrations: CapturedRegistration[];
}
{
    const registrations: CapturedRegistration[] = [];

    return {
        registrar: (method, path, _handler, metadata) => {
            registrations.push({ method, path, metadata });
        },
        registrations,
    };
}

const noopRouteHandler: RouteHandler = (context) => context.response.empty();

// Resolves the compiled route definition for a GET request against an already
// compiled Router, so tests can inspect the frozen post-compile metadata that
// Router.freezeRouteDefinitions() produces — the real shape consumers see.
function resolveCompiledRouteMetadata(router: Router, path: string): RouteDefinitionMetadata
{
    const context = testContext(new Request(`https://voltis.test${path}`));
    const resolveResult = router.resolve(context);

    if (resolveResult.status !== "matched")
    {
        throw new Error(`Expected GET ${path} to resolve to a matched route, got "${resolveResult.status}".`);
    }

    return resolveResult.handle.definition.metadata;
}

describe("RouteGroupRegistrar", () => {
    describe("HTTP method registration", () => {
        test("head() registers a route with HttpMethod.HEAD", () => {
            const { registrar, registrations } = createTrackingRegistrar();
            const groupRegistrar = RouteGroupRegistrar.createRoot(registrar);

            groupRegistrar.head("/ping", noopHandler);

            expect(registrations).toHaveLength(1);
            expect(registrations[0]?.method).toBe(HttpMethod.HEAD);
            expect(registrations[0]?.path).toBe("/ping");
        });

        test("post() registers a route with HttpMethod.POST", () => {
            const { registrar, registrations } = createTrackingRegistrar();
            const groupRegistrar = RouteGroupRegistrar.createRoot(registrar);

            groupRegistrar.post("/users", noopHandler);

            expect(registrations).toHaveLength(1);
            expect(registrations[0]?.method).toBe(HttpMethod.POST);
            expect(registrations[0]?.path).toBe("/users");
        });

        test("put() registers a route with HttpMethod.PUT", () => {
            const { registrar, registrations } = createTrackingRegistrar();
            const groupRegistrar = RouteGroupRegistrar.createRoot(registrar);

            groupRegistrar.put("/users/:id", noopHandler);

            expect(registrations).toHaveLength(1);
            expect(registrations[0]?.method).toBe(HttpMethod.PUT);
            expect(registrations[0]?.path).toBe("/users/:id");
        });

        test("patch() registers a route with HttpMethod.PATCH", () => {
            const { registrar, registrations } = createTrackingRegistrar();
            const groupRegistrar = RouteGroupRegistrar.createRoot(registrar);

            groupRegistrar.patch("/users/:id", noopHandler);

            expect(registrations).toHaveLength(1);
            expect(registrations[0]?.method).toBe(HttpMethod.PATCH);
            expect(registrations[0]?.path).toBe("/users/:id");
        });

        test("delete() registers a route with HttpMethod.DELETE", () => {
            const { registrar, registrations } = createTrackingRegistrar();
            const groupRegistrar = RouteGroupRegistrar.createRoot(registrar);

            groupRegistrar.delete("/users/:id", noopHandler);

            expect(registrations).toHaveLength(1);
            expect(registrations[0]?.method).toBe(HttpMethod.DELETE);
            expect(registrations[0]?.path).toBe("/users/:id");
        });

        test("options() registers a route with HttpMethod.OPTIONS", () => {
            const { registrar, registrations } = createTrackingRegistrar();
            const groupRegistrar = RouteGroupRegistrar.createRoot(registrar);

            groupRegistrar.options("/users", noopHandler);

            expect(registrations).toHaveLength(1);
            expect(registrations[0]?.method).toBe(HttpMethod.OPTIONS);
            expect(registrations[0]?.path).toBe("/users");
        });
    });

    describe("prefix resolution", () => {
        test("joins the group prefix with the route path for every registered route", () => {
            const { registrar, registrations } = createTrackingRegistrar();
            const groupRegistrar = RouteGroupRegistrar.createRoot(registrar);

            groupRegistrar.group("/api", (apiGroup) => {
                apiGroup.get("/users", noopHandler);
                apiGroup.post("/users", noopHandler);
            });

            expect(registrations).toHaveLength(2);
            expect(registrations[0]?.path).toBe("/api/users");
            expect(registrations[1]?.path).toBe("/api/users");
        });
    });

    describe("name prefix merging", () => {
        test("uses only the child name when the parent has no name prefix", () => {
            // root (namePrefix: null) + group name "api" → "api"
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar).group(
                { prefix: "/api", name: "api" },
                (apiGroup) => {
                    apiGroup.get("/users", noopHandler);
                }
            );

            expect(registrations[0]?.metadata.namePrefix).toBe("api");
        });

        test("uses only the parent name when the child group has no name", () => {
            // parent "api" + child group with no name → "api" is inherited unchanged
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar).group(
                { prefix: "/api", name: "api" },
                (apiGroup) => {
                    apiGroup.group("/v1", (v1Group) => {
                        v1Group.get("/users", noopHandler);
                    });
                }
            );

            expect(registrations[0]?.metadata.namePrefix).toBe("api");
        });

        test("joins parent and child names with a dot separator when both are set", () => {
            // parent "api" + child "v1" → "api.v1"
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar).group(
                { prefix: "/api", name: "api" },
                (apiGroup) => {
                    apiGroup.group({ prefix: "/v1", name: "v1" }, (v1Group) => {
                        v1Group.get("/users", noopHandler);
                    });
                }
            );

            expect(registrations[0]?.metadata.namePrefix).toBe("api.v1");
        });
    });

    describe("domain and subdomain inheritance", () => {
        test("propagates the group domain to all routes registered within it", () => {
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar).group(
                { prefix: "/", domain: "voltis.test" },
                (domainGroup) => {
                    domainGroup.get("/health", noopHandler);
                    domainGroup.post("/health", noopHandler);
                }
            );

            expect(registrations[0]?.metadata.domain).toBe("voltis.test");
            expect(registrations[1]?.metadata.domain).toBe("voltis.test");
        });

        test("inherits the parent group domain when the nested group does not override it", () => {
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar).group(
                { prefix: "/", domain: "voltis.test" },
                (domainGroup) => {
                    domainGroup.group("/api", (apiGroup) => {
                        apiGroup.get("/users", noopHandler);
                    });
                }
            );

            expect(registrations[0]?.metadata.domain).toBe("voltis.test");
        });
    });

    describe("produces() inheritance and isolation", () => {
        test("seeds an empty produces list on routes registered directly on the root, leaving the gate off by default", () => {
            // The root group seeds produces: [] (createRoot), so a route that
            // never declares anything carries an empty list — the negotiation
            // gate is opt-in and stays off.
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar).get("/users", noopHandler);

            expect(registrations[0]?.metadata.produces).toEqual([]);
        });

        test("records the media types declared via a route builder's own produces() on that route", () => {
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar)
                .get("/users", noopHandler)
                .produces(MediaType.Json, MediaType.Xml);

            expect(registrations[0]?.metadata.produces).toEqual([MediaType.Json, MediaType.Xml]);
        });

        test("Regression: a single route's produces() is isolated to that route and never leaks into its siblings", () => {
            // The key sibling-isolation guarantee. registerGroupedRoute clones
            // the group's produces per route ([...this.metadata.produces]), so
            // mutating one route's array via .produces() must not contaminate a
            // sibling registered from the same group. Without the per-route
            // clone, both routes would share one array and the second would
            // wrongly inherit the first's declaration.
            const { registrar, registrations } = createTrackingRegistrar();
            const rootGroup = RouteGroupRegistrar.createRoot(registrar);

            rootGroup.get("/json-only", noopHandler).produces(MediaType.Json);
            rootGroup.get("/sibling", noopHandler);

            expect(registrations[0]?.metadata.produces).toEqual([MediaType.Json]);
            // The sibling, declared on the same root group, must still be empty.
            expect(registrations[1]?.metadata.produces).toEqual([]);
        });

        test("Regression: two routes' produces arrays are distinct array instances, not a shared reference", () => {
            // Stronger form of the sibling-isolation contract: even before any
            // mutation, each route must own a fresh array. A shared reference
            // would make the per-route clone pointless — pushing to one would be
            // observable on the other.
            const { registrar, registrations } = createTrackingRegistrar();
            const rootGroup = RouteGroupRegistrar.createRoot(registrar);

            rootGroup.get("/first", noopHandler);
            rootGroup.get("/second", noopHandler);

            expect(registrations[0]?.metadata.produces).not.toBe(registrations[1]?.metadata.produces);
        });

        test("makes child routes accumulate the media types declared on a group's produces option", () => {
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar).group(
                { prefix: "/api", produces: [MediaType.Json] },
                (apiGroup) => {
                    apiGroup.get("/users", noopHandler);
                    apiGroup.post("/users", noopHandler);
                }
            );

            // Every route in the producing group inherits the group's declaration.
            expect(registrations[0]?.metadata.produces).toEqual([MediaType.Json]);
            expect(registrations[1]?.metadata.produces).toEqual([MediaType.Json]);
        });

        test("preserves the order of a multi-type group produces option on its child routes", () => {
            // Array edge case: the group option carries more than one type. The
            // spread `[...this.metadata.produces, ...groupOptions.produces]` must
            // keep them in declared order on each inheriting route — a single
            // element can never reveal an ordering bug.
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar).group(
                { prefix: "/api", produces: [MediaType.Json, MediaType.Xml, MediaType.Html] },
                (apiGroup) => {
                    apiGroup.get("/users", noopHandler);
                }
            );

            expect(registrations[0]?.metadata.produces).toEqual([
                MediaType.Json,
                MediaType.Xml,
                MediaType.Html,
            ]);
        });

        test("treats a group declared with an explicitly empty produces array as adding nothing to the parent", () => {
            // Array edge case distinct from omitting produces entirely: the
            // option is present but empty (`produces: []`). Spreading an empty
            // array must neither add nor drop anything, leaving the route with
            // only the parent's declaration — here the empty root, so [].
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar).group(
                { prefix: "/api", produces: [] },
                (apiGroup) => {
                    apiGroup.get("/users", noopHandler);
                }
            );

            expect(registrations[0]?.metadata.produces).toEqual([]);
        });

        test("accumulates parent-then-child produces down nested groups in declaration order, mirroring middleware accumulation", () => {
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar).group(
                { prefix: "/api", produces: [MediaType.Json] },
                (apiGroup) => {
                    apiGroup.group(
                        { prefix: "/v2", produces: [MediaType.Xml] },
                        (versionedGroup) => {
                            versionedGroup.get("/users", noopHandler);
                        }
                    );
                }
            );

            // Parent first, then child — the same parent → child ordering that
            // middleware inheritance uses (createChildRouteGroupMetadata).
            expect(registrations[0]?.metadata.produces).toEqual([MediaType.Json, MediaType.Xml]);
        });

        test("combines the inherited group produces with the route's own produces, group types first then route types", () => {
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar).group(
                { prefix: "/api", produces: [MediaType.Json] },
                (apiGroup) => {
                    apiGroup.get("/users", noopHandler).produces(MediaType.Xml);
                }
            );

            // A route both under a producing group AND calling its own
            // produces() ends up with both — the inherited clone seeds the
            // array, the route's call appends to it.
            expect(registrations[0]?.metadata.produces).toEqual([MediaType.Json, MediaType.Xml]);
        });

        test("does not leak a child group's produces option back up to a sibling route on the parent group", () => {
            // Inheritance flows strictly downward. A produces option on a nested
            // group must not contaminate routes declared directly on the parent.
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar).group(
                { prefix: "/api", produces: [MediaType.Json] },
                (apiGroup) => {
                    apiGroup.group(
                        { prefix: "/v2", produces: [MediaType.Xml] },
                        (versionedGroup) => {
                            versionedGroup.get("/users", noopHandler);
                        }
                    );

                    // Declared on the parent /api group, after the child group:
                    // it sees only the parent's [Json], never the child's [Xml].
                    apiGroup.get("/health", noopHandler);
                }
            );

            const versionedRoute = registrations.find((registration) => registration.path === "/api/v2/users");
            const parentRoute = registrations.find((registration) => registration.path === "/api/health");

            expect(versionedRoute?.metadata.produces).toEqual([MediaType.Json, MediaType.Xml]);
            expect(parentRoute?.metadata.produces).toEqual([MediaType.Json]);
        });

        test("treats a group with no produces option as inheriting only its parent's declarations unchanged", () => {
            // groupOptions.produces is optional; the `?? []` fallback means a
            // plain prefix group neither adds nor drops anything from the parent.
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar).group(
                { prefix: "/api", produces: [MediaType.Json] },
                (apiGroup) => {
                    apiGroup.group("/v2", (versionedGroup) => {
                        versionedGroup.get("/users", noopHandler);
                    });
                }
            );

            expect(registrations[0]?.metadata.produces).toEqual([MediaType.Json]);
        });
    });

    describe("produces() metadata after Router compilation", () => {
        test("freezes the produces array on routes built via the Router root path", () => {
            // freezeRouteDefinitions() must freeze metadata.produces so a
            // compiled route's declaration cannot be mutated at request time.
            // Exercised via the real Router root path (router.get), not only
            // via groups, since the root path constructs its own metadata.
            const router = new Router();

            router.get("/users", noopRouteHandler).produces(MediaType.Json);
            router.compile(createTestServiceContainer());

            const metadata = resolveCompiledRouteMetadata(router, "/users");

            expect(metadata.produces).toEqual([MediaType.Json]);
            expect(Object.isFrozen(metadata.produces)).toBe(true);
        });

        test("Regression: a frozen produces array rejects a push with a readonly-property TypeError, not because the array is missing", () => {
            // Object.freeze on the array means a stray push must throw rather
            // than silently corrupting a shared compiled route definition. ESM
            // modules are strict mode, so the push throws a TypeError.
            //
            // Pin the failure path: a bare `toThrow(TypeError)` would also pass
            // if `produces` regressed to undefined (`undefined.push` is likewise
            // a TypeError) — the test would then be green while covering
            // nothing. So first confirm the array exists, is populated, and is
            // frozen, then assert the *frozen-property* message ("readonly
            // property"), which only the frozen-array rejection path emits.
            const router = new Router();

            router.get("/users", noopRouteHandler).produces(MediaType.Json);
            router.compile(createTestServiceContainer());

            const metadata = resolveCompiledRouteMetadata(router, "/users");

            expect(metadata.produces).toEqual([MediaType.Json]);
            expect(Object.isFrozen(metadata.produces)).toBe(true);

            // `produces` is typed `readonly string[]`, so the cast is a
            // deliberate escape of the compile-time contract to exercise the
            // *runtime* guarantee: the array is `Object.freeze`d at compile time,
            // so a push must throw a TypeError. Compile-time readonly and the
            // runtime freeze are complementary — this asserts the latter, which
            // the type system alone cannot prove.
            expect(() => {
                (metadata.produces as string[]).push(MediaType.Xml);
            }).toThrow(/readonly property/i);
        });

        test("freezes an empty produces array for an undeclared route built via the Router root path", () => {
            // Even the opt-out default (no produces declared) must end up frozen
            // and empty after compilation — the gate-off state is locked in too.
            const router = new Router();

            router.get("/open", noopRouteHandler);
            router.compile(createTestServiceContainer());

            const metadata = resolveCompiledRouteMetadata(router, "/open");

            expect(metadata.produces).toEqual([]);
            expect(Object.isFrozen(metadata.produces)).toBe(true);
        });

        test("freezes the accumulated produces array on routes built via the Router group path", () => {
            // The group path constructs metadata.produces separately from the
            // root path; both must arrive frozen post-compile.
            const router = new Router();

            router.group({ prefix: "/api", produces: [MediaType.Json] }, (apiGroup) => {
                apiGroup.get("/users", noopRouteHandler).produces(MediaType.Xml);
            });
            router.compile(createTestServiceContainer());

            const metadata = resolveCompiledRouteMetadata(router, "/api/users");

            expect(metadata.produces).toEqual([MediaType.Json, MediaType.Xml]);
            expect(Object.isFrozen(metadata.produces)).toBe(true);
        });
    });
});
