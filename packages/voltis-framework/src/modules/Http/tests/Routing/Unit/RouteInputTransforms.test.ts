import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { RouteGroupRegistrar } from "@voltis/modules/Http/Routing/RouteGroupRegistrar";
import {
    RouteMiddlewareConfigurator,
    type RouteMutationGuard,
} from "@voltis/modules/Http/Routing/Internal/RouteMiddlewareConfigurator";
import { cloneRouteInputTransformsDefinition } from "@voltis/modules/Http/Routing/Helpers/cloneRouteInputTransformsDefinition";
import { createEmptyRouteInputTransformsDefinition } from "@voltis/modules/Http/Routing/Helpers/createEmptyRouteInputTransformsDefinition";
import { createEmptyRouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Helpers/createEmptyRouteMiddlewareDefinition";
import { createInheritedRouteCorsDefinition } from "@voltis/modules/Http/Cors/Helpers/createInheritedRouteCorsDefinition";
import { createInheritedRouteSecurityHeadersDefinition } from "@voltis/modules/Http/SecurityHeaders/Helpers/createInheritedRouteSecurityHeadersDefinition";
import { createInheritedRouteBodyLimit } from "@voltis/modules/Http/Routing/Helpers/createInheritedRouteBodyLimit";
import { TrimStrings } from "@voltis/modules/Http/Inputs/Transforms/TrimStrings";
import { ConvertEmptyStringsToNull } from "@voltis/modules/Http/Inputs/Transforms/ConvertEmptyStringsToNull";
import type { InputTransform, InputTransformReference } from "@voltis/modules/Http/Inputs/Transforms/InputTransform";
import type { RouteDefinitionMetadata } from "@voltis/modules/Http/Routing/Types/RouteDefinition";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

// ---------------------------------------------------------------------------
// Helpers and fixtures (declared above the cases per the testing conventions).
// ---------------------------------------------------------------------------

const noopRouteHandler: RouteHandler = (context) => context.response.empty();

const noopHandler: RouteHandler = () => new HttpResponse();

// Two dummy userland transforms. Identity for input transforms is the class
// reference itself, so any class implementing InputTransform is a valid
// exclusion ref — these stand in for userland transforms and keep the tests
// independent of the built-ins' apply() behaviour.
class DummyTransformOne implements InputTransform
{
    public apply(input: unknown): unknown
    {
        return input;
    }
}

class DummyTransformTwo implements InputTransform
{
    public apply(input: unknown): unknown
    {
        return input;
    }
}

// Minimal concrete RouteMiddlewareConfigurator that exposes the protected
// input-transforms definition, so the abstract base's `.withoutInputTransform()`
// can be unit-tested in isolation from Router/RouteGroupRegistrar — mirrors the
// TestRouteMiddlewareConfigurator harness in RouteMiddlewareConfigurator.test.ts.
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

    public get inputTransformsDefinition()
    {
        return this.routeInputTransformsDefinition;
    }
}

type CapturedRegistration = {
    method: HttpMethod;
    path: string;
    metadata: RouteDefinitionMetadata;
};

// The group-registration capture harness used by RouteGroupRegistrar.test.ts:
// records the per-route metadata the group builder produces for each route, so
// inheritance and isolation of the excluded set can be asserted before compile.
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

// Resolves the compiled, frozen metadata for a matched route against a compiled
// Router — the real shape consumers see, and where freezeRouteDefinitions() has
// run. Mirrors the helper in RouteGroupRegistrar.test.ts, but takes the method
// because most input-transform routes under test are POST (the canonical body
// route), and route resolution is method-aware.
function resolveCompiledRouteMetadata(
    router: Router,
    path: string,
    method: HttpMethod = HttpMethod.GET
): RouteDefinitionMetadata
{
    const context = testContext(new Request(`https://voltis.test${path}`, { method: method }));
    const resolveResult = router.resolve(context);

    if (resolveResult.status !== "matched")
    {
        throw new Error(`Expected ${method} ${path} to resolve to a matched route, got "${resolveResult.status}".`);
    }

    return resolveResult.handle.definition.metadata;
}

function findRegistration(registrations: CapturedRegistration[], path: string): CapturedRegistration
{
    const registration = registrations.find((candidate) => candidate.path === path);

    if (registration === undefined)
    {
        throw new Error(`No registration captured for path "${path}".`);
    }

    return registration;
}

// ---------------------------------------------------------------------------
// Tests.
// ---------------------------------------------------------------------------

describe("RouteInputTransforms", () => {
    describe("createEmptyRouteInputTransformsDefinition()", () => {
        test("produces a definition whose excluded list is empty", () => {
            const definition = createEmptyRouteInputTransformsDefinition();

            expect(definition.excluded).toEqual([]);
        });

        test("produces a fresh excluded array per call rather than a shared module-level reference", () => {
            // Each route/group seeds its own definition; sharing one array would
            // make every route's exclusions leak into every other. Pin distinct
            // instances so the per-call freshness is guaranteed even before any
            // mutation.
            const first = createEmptyRouteInputTransformsDefinition();
            const second = createEmptyRouteInputTransformsDefinition();

            expect(first.excluded).not.toBe(second.excluded);

            first.excluded.push(TrimStrings);

            expect(second.excluded).toEqual([]);
        });
    });

    describe("cloneRouteInputTransformsDefinition()", () => {
        test("copies the excluded references into the clone, preserving order", () => {
            const original = createEmptyRouteInputTransformsDefinition();
            original.excluded.push(TrimStrings, ConvertEmptyStringsToNull);

            const clone = cloneRouteInputTransformsDefinition(original);

            expect(clone.excluded).toEqual([TrimStrings, ConvertEmptyStringsToNull]);
        });

        test("clones from an empty definition to an empty, independent excluded array", () => {
            const original = createEmptyRouteInputTransformsDefinition();

            const clone = cloneRouteInputTransformsDefinition(original);

            expect(clone.excluded).toEqual([]);
            expect(clone.excluded).not.toBe(original.excluded);
        });

        test("returns an independent copy: mutating the clone's excluded list does not affect the original", () => {
            // The clone is what each child group / route receives. A mutation on
            // the child (adding its own exclusion) must never reach back into the
            // parent group's accumulator — the core inheritance-isolation
            // guarantee, tested here at the helper level.
            const original = createEmptyRouteInputTransformsDefinition();
            original.excluded.push(TrimStrings);

            const clone = cloneRouteInputTransformsDefinition(original);
            clone.excluded.push(ConvertEmptyStringsToNull);

            expect(clone.excluded).toEqual([TrimStrings, ConvertEmptyStringsToNull]);
            expect(original.excluded).toEqual([TrimStrings]);
        });

        test("returns an independent copy: mutating the original after cloning does not affect the clone", () => {
            // The reverse direction of the isolation guarantee: once a child has
            // its clone, later additions to the parent accumulator must not bleed
            // into the already-produced child.
            const original = createEmptyRouteInputTransformsDefinition();
            original.excluded.push(TrimStrings);

            const clone = cloneRouteInputTransformsDefinition(original);
            original.excluded.push(ConvertEmptyStringsToNull);

            expect(original.excluded).toEqual([TrimStrings, ConvertEmptyStringsToNull]);
            expect(clone.excluded).toEqual([TrimStrings]);
        });

        test("is a shallow copy: the same class references are shared, only the containing array is new", () => {
            // Identity matters — exclusion is matched by reference in
            // InputTransformStackBuilder. The clone must carry the *same* class
            // objects (not copies), so a cloned exclusion still matches the
            // global registry entry; only the array wrapper is fresh.
            const original = createEmptyRouteInputTransformsDefinition();
            original.excluded.push(TrimStrings);

            const clone = cloneRouteInputTransformsDefinition(original);

            expect(clone.excluded).not.toBe(original.excluded);
            expect(clone.excluded[0]).toBe(TrimStrings);
        });
    });

    describe("withoutInputTransform() on the configurator base", () => {
        test("records a single excluded transform reference and calls the mutation guard exactly once", () => {
            let mutationGuardCallCount = 0;
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                mutationGuardCallCount++;
            });

            configurator.withoutInputTransform(TrimStrings);

            expect(mutationGuardCallCount).toBe(1);
            expect(configurator.inputTransformsDefinition.excluded).toEqual([TrimStrings]);
        });

        test("stores the class reference itself by identity, not a name or string key", () => {
            // Unlike withoutMiddleware (which resolves groups/aliases/instances),
            // a transform reference is always the class — stored verbatim so the
            // stack builder can match it by reference against the global registry.
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.withoutInputTransform(ConvertEmptyStringsToNull);

            expect(configurator.inputTransformsDefinition.excluded[0]).toBe(ConvertEmptyStringsToNull);
        });

        test("accumulates multiple references passed in a single variadic call, preserving argument order", () => {
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.withoutInputTransform(TrimStrings, ConvertEmptyStringsToNull);

            expect(configurator.inputTransformsDefinition.excluded).toEqual([
                TrimStrings,
                ConvertEmptyStringsToNull,
            ]);
        });

        test("accumulates references across multiple calls in call order rather than replacing them", () => {
            // Each call appends; a later call never resets earlier exclusions —
            // mirrors how middleware().before and produces() accumulate.
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.withoutInputTransform(TrimStrings);
            configurator.withoutInputTransform(ConvertEmptyStringsToNull, DummyTransformOne);

            expect(configurator.inputTransformsDefinition.excluded).toEqual([
                TrimStrings,
                ConvertEmptyStringsToNull,
                DummyTransformOne,
            ]);
        });

        test("returns the same configurator instance so the call is chainable", () => {
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            const returned = configurator.withoutInputTransform(TrimStrings);

            expect(returned).toBe(configurator);
        });

        test("accepts userland transform classes, not only the framework built-ins", () => {
            // Any class implementing InputTransform is a legal exclusion ref;
            // exclusion is purely reference identity, so userland transforms are
            // first-class here.
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.withoutInputTransform(DummyTransformOne, DummyTransformTwo);

            expect(configurator.inputTransformsDefinition.excluded).toEqual([
                DummyTransformOne,
                DummyTransformTwo,
            ]);
        });

        test("treats an empty variadic call as a no-op that still consults the mutation guard", () => {
            // Edge case: withoutInputTransform() with no arguments. The guard is
            // the frozen-route gate and must still fire, but nothing is appended.
            let mutationGuardCallCount = 0;
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                mutationGuardCallCount++;
            });

            const returned = configurator.withoutInputTransform();

            expect(returned).toBe(configurator);
            expect(mutationGuardCallCount).toBe(1);
            expect(configurator.inputTransformsDefinition.excluded).toEqual([]);
        });

        test("retains a duplicate reference as two separate entries without de-duplicating", () => {
            // The configurator is a thin append; de-duplication is the stack
            // builder's concern (it uses a Set). Pinning this guards against a
            // future change that silently collapses duplicates and surprises a
            // caller relying on the raw recorded order/count.
            const configurator = new TestRouteMiddlewareConfigurator(() => {});

            configurator.withoutInputTransform(TrimStrings);
            configurator.withoutInputTransform(TrimStrings);

            expect(configurator.inputTransformsDefinition.excluded).toEqual([TrimStrings, TrimStrings]);
        });
    });

    describe("withoutInputTransform() mutation-guard ordering", () => {
        test("the guard fires before the push, so a throwing guard leaves the excluded list untouched", () => {
            // The guard-before-mutation ordering is what makes a frozen (compiled)
            // router reject a stray .withoutInputTransform() without corrupting the
            // shared excluded array. This mirrors the same guard test asserted for
            // .withoutMiddleware() / .produces() — the throwing guard stands in for
            // the post-compile frozen-route state.
            const configurator = new TestRouteMiddlewareConfigurator(() => {
                throw new Error("Routes are frozen.");
            });

            expect(() => {
                configurator.withoutInputTransform(TrimStrings);
            }).toThrow("Routes are frozen.");
            expect(configurator.inputTransformsDefinition.excluded).toEqual([]);
        });

        test("a real compiled Router rejects .withoutInputTransform() on a route builder retained past compile", () => {
            // The concrete frozen-route case the throwing-guard test stands in
            // for: holding a route builder, compiling, then mutating must throw
            // the router's own post-compile guard message — and the specific
            // "after the router has been compiled" signal, not merely "something
            // threw", so a different future error cannot pass this by accident.
            const router = new Router();
            const builder = router.post("/raw", noopRouteHandler);

            router.compile(createTestServiceContainer());

            expect(() => {
                builder.withoutInputTransform(TrimStrings);
            }).toThrow(/after the router has been compiled/i);
        });
    });

    describe("withoutInputTransform() on a real route via the Router root path", () => {
        test("records the excluded transform in the route's metadata.inputTransforms.excluded", () => {
            const router = new Router();

            router.post("/raw", noopRouteHandler).withoutInputTransform(ConvertEmptyStringsToNull);
            router.compile(createTestServiceContainer());

            const metadata = resolveCompiledRouteMetadata(router, "/raw", HttpMethod.POST);

            expect(metadata.inputTransforms.excluded).toEqual([ConvertEmptyStringsToNull]);
        });

        test("accumulates multiple excluded transforms on one route in declaration order", () => {
            const router = new Router();

            router
                .post("/raw", noopRouteHandler)
                .withoutInputTransform(TrimStrings)
                .withoutInputTransform(ConvertEmptyStringsToNull);
            router.compile(createTestServiceContainer());

            const metadata = resolveCompiledRouteMetadata(router, "/raw", HttpMethod.POST);

            expect(metadata.inputTransforms.excluded).toEqual([TrimStrings, ConvertEmptyStringsToNull]);
        });

        test("leaves the excluded list empty for a route that never opts out", () => {
            // The default: a route with no .withoutInputTransform() call carries
            // an empty excluded set, so every global transform applies to it.
            const router = new Router();

            router.post("/normal", noopRouteHandler);
            router.compile(createTestServiceContainer());

            const metadata = resolveCompiledRouteMetadata(router, "/normal", HttpMethod.POST);

            expect(metadata.inputTransforms.excluded).toEqual([]);
        });

        test("isolates one route's exclusion from a sibling route declared on the same router", () => {
            // Each root route builds its own metadata, so an exclusion on one
            // route must never appear on a sibling. Pin the exact excluded set on
            // both routes — the excluding one has [ConvertEmptyStringsToNull], the
            // sibling stays empty.
            const router = new Router();

            router.post("/raw", noopRouteHandler).withoutInputTransform(ConvertEmptyStringsToNull);
            router.post("/normal", noopRouteHandler);
            router.compile(createTestServiceContainer());

            expect(resolveCompiledRouteMetadata(router, "/raw", HttpMethod.POST).inputTransforms.excluded)
                .toEqual([ConvertEmptyStringsToNull]);
            expect(resolveCompiledRouteMetadata(router, "/normal", HttpMethod.POST).inputTransforms.excluded)
                .toEqual([]);
        });
    });

    describe("group inheritance of input-transform exclusions", () => {
        test("propagates a group-level exclusion to every route defined inside the group", () => {
            const { registrar, registrations } = createTrackingRegistrar();
            const rootGroup = RouteGroupRegistrar.createRoot(registrar);

            rootGroup.group("/api", (apiGroup) => {
                apiGroup.withoutInputTransform(TrimStrings);
                apiGroup.get("/users", noopHandler);
                apiGroup.post("/users", noopHandler);
            });

            // Both routes in the group inherit the group's single exclusion.
            expect(findRegistration(registrations, "/api/users").metadata.inputTransforms.excluded)
                .toEqual([TrimStrings]);
            expect(registrations.filter((registration) => registration.path === "/api/users"))
                .toHaveLength(2);

            for (const registration of registrations)
            {
                expect(registration.metadata.inputTransforms.excluded).toEqual([TrimStrings]);
            }
        });

        test("combines the inherited group exclusion with a route's own exclusion, group first then route", () => {
            // A route both under an excluding group AND calling its own
            // .withoutInputTransform() ends up with both — the inherited clone
            // seeds the array, the route's call appends to it. Pin the exact
            // ordered set [group, route].
            const { registrar, registrations } = createTrackingRegistrar();
            const rootGroup = RouteGroupRegistrar.createRoot(registrar);

            rootGroup.group("/api", (apiGroup) => {
                apiGroup.withoutInputTransform(TrimStrings);
                apiGroup.post("/raw", noopHandler).withoutInputTransform(ConvertEmptyStringsToNull);
            });

            expect(findRegistration(registrations, "/api/raw").metadata.inputTransforms.excluded)
                .toEqual([TrimStrings, ConvertEmptyStringsToNull]);
        });

        test("accumulates parent-then-child group exclusions down nested groups in declaration order", () => {
            // Nested groups: the child group inherits the parent's exclusions and
            // adds its own. A route inside the child carries both, parent first —
            // the same parent → child ordering middleware inheritance uses.
            const { registrar, registrations } = createTrackingRegistrar();
            const rootGroup = RouteGroupRegistrar.createRoot(registrar);

            rootGroup.group("/api", (apiGroup) => {
                apiGroup.withoutInputTransform(TrimStrings);

                apiGroup.group("/v2", (versionedGroup) => {
                    versionedGroup.withoutInputTransform(ConvertEmptyStringsToNull);
                    versionedGroup.get("/users", noopHandler);
                });
            });

            expect(findRegistration(registrations, "/api/v2/users").metadata.inputTransforms.excluded)
                .toEqual([TrimStrings, ConvertEmptyStringsToNull]);
        });

        test("combines parent group, child group, and route exclusions in that order on a deeply nested route", () => {
            // The full stack: parent group → child group → the route's own call,
            // each contributing one exclusion, accumulated in declaration order.
            const { registrar, registrations } = createTrackingRegistrar();
            const rootGroup = RouteGroupRegistrar.createRoot(registrar);

            rootGroup.group("/api", (apiGroup) => {
                apiGroup.withoutInputTransform(TrimStrings);

                apiGroup.group("/v2", (versionedGroup) => {
                    versionedGroup.withoutInputTransform(ConvertEmptyStringsToNull);
                    versionedGroup.post("/raw", noopHandler).withoutInputTransform(DummyTransformOne);
                });
            });

            expect(findRegistration(registrations, "/api/v2/raw").metadata.inputTransforms.excluded)
                .toEqual([TrimStrings, ConvertEmptyStringsToNull, DummyTransformOne]);
        });

        test("does not leak a nested group's exclusion up to a sibling route on the parent group", () => {
            // Inheritance flows strictly downward. An exclusion added on a child
            // group must not contaminate a route declared directly on the parent
            // group after it. Pin both: the nested route has [parent, child]; the
            // parent-level route has only [parent].
            const { registrar, registrations } = createTrackingRegistrar();
            const rootGroup = RouteGroupRegistrar.createRoot(registrar);

            rootGroup.group("/api", (apiGroup) => {
                apiGroup.withoutInputTransform(TrimStrings);

                apiGroup.group("/v2", (versionedGroup) => {
                    versionedGroup.withoutInputTransform(ConvertEmptyStringsToNull);
                    versionedGroup.get("/users", noopHandler);
                });

                // Declared on the parent /api group, after the child group: it
                // sees only the parent's [TrimStrings], never the child's.
                apiGroup.get("/health", noopHandler);
            });

            expect(findRegistration(registrations, "/api/v2/users").metadata.inputTransforms.excluded)
                .toEqual([TrimStrings, ConvertEmptyStringsToNull]);
            expect(findRegistration(registrations, "/api/health").metadata.inputTransforms.excluded)
                .toEqual([TrimStrings]);
        });

        test("does not leak one route's own exclusion into a sibling route in the same group", () => {
            // registerGroupedRoute clones the group's exclusions per route, so a
            // route's own .withoutInputTransform() must not contaminate a sibling
            // built from the same group. The group itself has no exclusion here,
            // so the excluding route has [route] and the sibling stays empty.
            const { registrar, registrations } = createTrackingRegistrar();
            const rootGroup = RouteGroupRegistrar.createRoot(registrar);

            rootGroup.group("/api", (apiGroup) => {
                apiGroup.post("/raw", noopHandler).withoutInputTransform(ConvertEmptyStringsToNull);
                apiGroup.get("/users", noopHandler);
            });

            expect(findRegistration(registrations, "/api/raw").metadata.inputTransforms.excluded)
                .toEqual([ConvertEmptyStringsToNull]);
            expect(findRegistration(registrations, "/api/users").metadata.inputTransforms.excluded)
                .toEqual([]);
        });

        test("leaves a sibling group entirely unaffected by another group's exclusion", () => {
            // Isolation across siblings: an exclusion on one top-level group must
            // not reach routes in a separate top-level group. The excluded group's
            // route has [TrimStrings]; the other group's route is empty.
            const { registrar, registrations } = createTrackingRegistrar();
            const rootGroup = RouteGroupRegistrar.createRoot(registrar);

            rootGroup.group("/api", (apiGroup) => {
                apiGroup.withoutInputTransform(TrimStrings);
                apiGroup.get("/users", noopHandler);
            });

            rootGroup.group("/admin", (adminGroup) => {
                adminGroup.get("/users", noopHandler);
            });

            expect(findRegistration(registrations, "/api/users").metadata.inputTransforms.excluded)
                .toEqual([TrimStrings]);
            expect(findRegistration(registrations, "/admin/users").metadata.inputTransforms.excluded)
                .toEqual([]);
        });

        test("gives each route in a group its own excluded array instance, not a shared reference", () => {
            // Stronger isolation form: even when two routes inherit the identical
            // group exclusion, each must own a distinct array. A shared reference
            // would make a later route-level .withoutInputTransform() observable
            // on a sibling.
            const { registrar, registrations } = createTrackingRegistrar();
            const rootGroup = RouteGroupRegistrar.createRoot(registrar);

            rootGroup.group("/api", (apiGroup) => {
                apiGroup.withoutInputTransform(TrimStrings);
                apiGroup.get("/first", noopHandler);
                apiGroup.get("/second", noopHandler);
            });

            const first = findRegistration(registrations, "/api/first");
            const second = findRegistration(registrations, "/api/second");

            expect(first.metadata.inputTransforms.excluded)
                .not.toBe(second.metadata.inputTransforms.excluded);
            expect(first.metadata.inputTransforms.excluded).toEqual([TrimStrings]);
            expect(second.metadata.inputTransforms.excluded).toEqual([TrimStrings]);
        });

        test("does not retroactively apply a group exclusion declared after a route was registered", () => {
            // registerGroupedRoute clones the group's exclusions at registration
            // time, so a route registered before the group's .withoutInputTransform()
            // call captures the empty set, while one registered after captures it.
            // Pins the snapshot-at-registration semantics.
            const { registrar, registrations } = createTrackingRegistrar();
            const rootGroup = RouteGroupRegistrar.createRoot(registrar);

            rootGroup.group("/api", (apiGroup) => {
                apiGroup.get("/before", noopHandler);
                apiGroup.withoutInputTransform(TrimStrings);
                apiGroup.get("/after", noopHandler);
            });

            expect(findRegistration(registrations, "/api/before").metadata.inputTransforms.excluded)
                .toEqual([]);
            expect(findRegistration(registrations, "/api/after").metadata.inputTransforms.excluded)
                .toEqual([TrimStrings]);
        });
    });

    describe("input-transform exclusions after Router compilation", () => {
        test("freezes the excluded array on a route built via the Router root path", () => {
            // freezeRouteDefinitions() must freeze metadata.inputTransforms.excluded
            // so a compiled route's exclusion set cannot be mutated at request time.
            const router = new Router();

            router.post("/raw", noopRouteHandler).withoutInputTransform(ConvertEmptyStringsToNull);
            router.compile(createTestServiceContainer());

            const metadata = resolveCompiledRouteMetadata(router, "/raw", HttpMethod.POST);

            expect(metadata.inputTransforms.excluded).toEqual([ConvertEmptyStringsToNull]);
            expect(Object.isFrozen(metadata.inputTransforms.excluded)).toBe(true);
        });

        test("freezes the inputTransforms definition object itself, not only its excluded array", () => {
            // Router.freezeRouteDefinitions() freezes both the `excluded` array
            // AND the wrapping `inputTransforms` object, so neither the list nor
            // the holder can be swapped or mutated post-compile.
            const router = new Router();

            router.post("/raw", noopRouteHandler).withoutInputTransform(TrimStrings);
            router.compile(createTestServiceContainer());

            const metadata = resolveCompiledRouteMetadata(router, "/raw", HttpMethod.POST);

            expect(Object.isFrozen(metadata.inputTransforms)).toBe(true);
        });

        test("freezes an empty excluded array for a route that declared no opt-out", () => {
            // The default state is locked in too: even an empty exclusion set must
            // arrive frozen after compilation, so nothing can push into it later.
            const router = new Router();

            router.post("/normal", noopRouteHandler);
            router.compile(createTestServiceContainer());

            const metadata = resolveCompiledRouteMetadata(router, "/normal", HttpMethod.POST);

            expect(metadata.inputTransforms.excluded).toEqual([]);
            expect(Object.isFrozen(metadata.inputTransforms.excluded)).toBe(true);
        });

        test("Regression: a frozen excluded array rejects a push with a readonly-property TypeError, not because the array is missing", () => {
            // Object.freeze on the array means a stray push must throw rather than
            // silently corrupting a shared compiled route definition. ESM modules
            // are strict mode, so the push throws a TypeError.
            //
            // Pin the failure path: a bare toThrow(TypeError) would also pass if
            // `excluded` regressed to undefined (`undefined.push` is likewise a
            // TypeError) — the test would then be green while covering nothing. So
            // first confirm the array exists, is populated, and is frozen, then
            // assert the *frozen-property* message ("readonly property"), which
            // only the frozen-array rejection path emits.
            const router = new Router();

            router.post("/raw", noopRouteHandler).withoutInputTransform(TrimStrings);
            router.compile(createTestServiceContainer());

            const metadata = resolveCompiledRouteMetadata(router, "/raw", HttpMethod.POST);

            expect(metadata.inputTransforms.excluded).toEqual([TrimStrings]);
            expect(Object.isFrozen(metadata.inputTransforms.excluded)).toBe(true);

            // `excluded` is typed `InputTransformReference[]`, but post-compile it
            // is `Object.freeze`d. The cast deliberately escapes the compile-time
            // type to exercise the *runtime* freeze guarantee.
            expect(() => {
                (metadata.inputTransforms.excluded as InputTransformReference[]).push(ConvertEmptyStringsToNull);
            }).toThrow(/readonly property/i);
        });

        test("freezes the accumulated group + route exclusions on a route built via the Router group path", () => {
            // The group path constructs metadata.inputTransforms separately from
            // the root path; both must arrive frozen post-compile, with the
            // accumulated set intact.
            const router = new Router();

            router.group("/api", (apiGroup) => {
                apiGroup.withoutInputTransform(TrimStrings);
                apiGroup.post("/raw", noopRouteHandler).withoutInputTransform(ConvertEmptyStringsToNull);
            });
            router.compile(createTestServiceContainer());

            const metadata = resolveCompiledRouteMetadata(router, "/api/raw", HttpMethod.POST);

            expect(metadata.inputTransforms.excluded).toEqual([TrimStrings, ConvertEmptyStringsToNull]);
            expect(Object.isFrozen(metadata.inputTransforms.excluded)).toBe(true);
        });
    });
});
