import { describe, expect, test } from "bun:test";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { ControllerActionRouteIndex } from "@voltis/modules/Http/Routing/ControllerActionRouteIndex";
import {
    controllerActionReferenceBrand,
    type ControllerActionReference,
} from "@voltis/modules/Http/Controllers/ControllerActionReference";
import { UnknownRouteActionError } from "@voltis/modules/Http/Routing/Errors/UnknownRouteActionError";
import { AmbiguousRouteActionError } from "@voltis/modules/Http/Routing/Errors/AmbiguousRouteActionError";
import { RouteUrlGenerationError } from "@voltis/modules/Http/Routing/Errors/RouteUrlGenerationError";
import { createRouteDefinition } from "@voltis/modules/Testing/Internal/Http/RoutingTestHelpers";
import type { RouteDefinition, RouteDefinitionMetadata } from "@voltis/modules/Http/Routing/Types/RouteDefinition";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";

/**
 * Focused unit suite for {@link ControllerActionRouteIndex} — the compile-time
 * lookup behind `urls.action(SomeController.method, ...)`.
 *
 * The contract this class exists to uphold is MINIFICATION SAFETY: it keys every
 * action by the controller's constructor REFERENCE (identity), never by its
 * `.name`. Under a minifier two unrelated classes can collapse to the same
 * single-letter `.name`, so a name-keyed index would silently cross-wire them;
 * a reference-keyed one cannot. These tests assert that property DIRECTLY —
 * including the decisive case of two classes forced to share a `.name` — plus
 * the two generation-time error branches (`UnknownRouteActionError` for zero
 * routes, `AmbiguousRouteActionError` for more than one).
 *
 * Inputs are built straight from RouteDefinition[] via the shared helper, with
 * the handler set to a controller-action reference. The reference is constructed
 * directly with its brand symbol: the index only reads `handler.controllerClass`
 * + `handler.methodName` (behind the `isControllerActionReference` guard) and is
 * indifferent to how the reference was produced — the real `bindController()`
 * path is exercised end-to-end by the UrlGenerator integration suite.
 */

// Plain classes used purely as identity keys — the index never instantiates
// them, it only stores and compares their constructor references.
class InvoiceController {}
class UserController {}

function asServiceConstructor(controllerClass: unknown): ServiceConstructor
{
    return controllerClass as ServiceConstructor;
}

function actionReference(controllerClass: unknown, methodName: string): ControllerActionReference
{
    return {
        [controllerActionReferenceBrand]: true,
        controllerClass: asServiceConstructor(controllerClass),
        methodName: methodName,
    };
}

function actionRoute(
    method: HttpMethod,
    path: string,
    controllerClass: unknown,
    methodName: string,
    metadata: Partial<RouteDefinitionMetadata> = {}
): RouteDefinition
{
    return createRouteDefinition(method, path, metadata, actionReference(controllerClass, methodName));
}

describe("ControllerActionRouteIndex", () => {

    describe("reference-identity keying (the minification-safety guarantee)", () => {

        test("resolves an action to its route via the controller's constructor reference", () => {
            const index = ControllerActionRouteIndex.build([
                actionRoute(HttpMethod.GET, "/invoices/:id", InvoiceController, "show", { name: "invoices.show" }),
            ]);

            const entry = index.requireByAction(asServiceConstructor(InvoiceController), "show");

            expect(entry.path).toBe("/invoices/:id");
            expect(entry.name).toBe("invoices.show");
            expect(entry.method).toBe(HttpMethod.GET);
        });

        test("two DISTINCT controller classes sharing a method name do NOT collide — keyed by class reference, not by the shared method name", () => {
            // Both expose "show"; a method-name-keyed index would overwrite one
            // with the other. Reference keying keeps them separate.
            const index = ControllerActionRouteIndex.build([
                actionRoute(HttpMethod.GET, "/invoices/:id", InvoiceController, "show", { name: "invoices.show" }),
                actionRoute(HttpMethod.GET, "/users/:id", UserController, "show", { name: "users.show" }),
            ]);

            expect(index.requireByAction(asServiceConstructor(InvoiceController), "show").path).toBe("/invoices/:id");
            expect(index.requireByAction(asServiceConstructor(UserController), "show").path).toBe("/users/:id");
        });

        test("the SAME constructor reference used at build and at lookup keys identically — the module-singleton guarantee", () => {
            // A class imported anywhere is the same reference (JS module singleton),
            // so the exact constructor used to register the route resolves it back.
            const index = ControllerActionRouteIndex.build([
                actionRoute(HttpMethod.GET, "/invoices", InvoiceController, "index", { name: "invoices.index" }),
            ]);

            expect(index.requireByAction(asServiceConstructor(InvoiceController), "index").name).toBe("invoices.index");
        });

        test("two classes forced to share the SAME .name but with distinct references do NOT collide — keying is reference identity, never .name (the exact minifier hazard)", () => {
            // This is the decisive minification-safety case. A minifier can mangle
            // two unrelated controllers to an identical single-letter `.name`; the
            // index must still tell them apart by reference.
            class Alpha {}
            class Beta {}
            Object.defineProperty(Beta, "name", { value: "Alpha" });

            // Precondition: the two references now share a .name but are distinct
            // objects — exactly the post-minification collision shape.
            expect(Beta.name).toBe("Alpha");
            expect(Alpha.name).toBe(Beta.name);
            expect((Alpha as unknown) === (Beta as unknown)).toBe(false);

            const index = ControllerActionRouteIndex.build([
                actionRoute(HttpMethod.GET, "/alpha", Alpha, "handle", { name: "alpha" }),
                actionRoute(HttpMethod.GET, "/beta", Beta, "handle", { name: "beta" }),
            ]);

            expect(index.requireByAction(asServiceConstructor(Alpha), "handle").path).toBe("/alpha");
            expect(index.requireByAction(asServiceConstructor(Beta), "handle").path).toBe("/beta");
        });
    });

    describe("UnknownRouteActionError — no route bound to the action (zero entries)", () => {

        test("an action on a class with no indexed routes throws UnknownRouteActionError — pinned to the zero-route branch, not the ambiguity branch", () => {
            const index = ControllerActionRouteIndex.build([
                actionRoute(HttpMethod.GET, "/users/:id", UserController, "show", { name: "users.show" }),
            ]);

            const resolveUnbound = () => index.requireByAction(asServiceConstructor(InvoiceController), "show");

            expect(resolveUnbound).toThrow(UnknownRouteActionError);

            let thrown: unknown;
            try
            {
                resolveUnbound();
            }
            catch (error)
            {
                thrown = error;
            }

            expect(thrown).toBeInstanceOf(UnknownRouteActionError);
            expect(thrown).toBeInstanceOf(RouteUrlGenerationError);
            expect(thrown).not.toBeInstanceOf(AmbiguousRouteActionError);
            if (thrown instanceof UnknownRouteActionError)
            {
                expect(thrown.methodName).toBe("show");
                expect(thrown.code).toBe("unknown-route-action");
            }
        });

        test("a class that IS indexed but for a DIFFERENT method throws UnknownRouteActionError for the missing method — lookup is per (class, method), not per class", () => {
            const index = ControllerActionRouteIndex.build([
                actionRoute(HttpMethod.GET, "/invoices/:id", InvoiceController, "show", { name: "invoices.show" }),
            ]);

            const resolveMissingMethod = () => index.requireByAction(asServiceConstructor(InvoiceController), "destroy");

            expect(resolveMissingMethod).toThrow(UnknownRouteActionError);
            expect(resolveMissingMethod).toThrow("destroy");
        });
    });

    describe("AmbiguousRouteActionError — more than one route bound to the action", () => {

        test("the same (class, method) bound to TWO routes throws AmbiguousRouteActionError carrying the route count — pinned to the ambiguity branch, not the zero-route branch", () => {
            const index = ControllerActionRouteIndex.build([
                actionRoute(HttpMethod.GET, "/invoices/:id", InvoiceController, "show", { name: "invoices.show.read" }),
                actionRoute(HttpMethod.POST, "/invoices/:id/sync", InvoiceController, "show", { name: "invoices.show.sync" }),
            ]);

            const resolveAmbiguous = () => index.requireByAction(asServiceConstructor(InvoiceController), "show");

            expect(resolveAmbiguous).toThrow(AmbiguousRouteActionError);

            let thrown: unknown;
            try
            {
                resolveAmbiguous();
            }
            catch (error)
            {
                thrown = error;
            }

            expect(thrown).toBeInstanceOf(AmbiguousRouteActionError);
            expect(thrown).toBeInstanceOf(RouteUrlGenerationError);
            expect(thrown).not.toBeInstanceOf(UnknownRouteActionError);
            if (thrown instanceof AmbiguousRouteActionError)
            {
                expect(thrown.methodName).toBe("show");
                expect(thrown.routeCount).toBe(2);
                expect(thrown.code).toBe("ambiguous-route-action");
            }
        });

        test("the reported route count reflects the actual number of bound routes (three)", () => {
            const index = ControllerActionRouteIndex.build([
                actionRoute(HttpMethod.GET, "/invoices/:id", InvoiceController, "show", { name: "a" }),
                actionRoute(HttpMethod.POST, "/invoices/:id/sync", InvoiceController, "show", { name: "b" }),
                actionRoute(HttpMethod.PUT, "/invoices/:id/refresh", InvoiceController, "show", { name: "c" }),
            ]);

            let thrown: unknown;
            try
            {
                index.requireByAction(asServiceConstructor(InvoiceController), "show");
            }
            catch (error)
            {
                thrown = error;
            }

            expect(thrown).toBeInstanceOf(AmbiguousRouteActionError);
            if (thrown instanceof AmbiguousRouteActionError)
            {
                expect(thrown.routeCount).toBe(3);
            }
        });
    });

    describe("build — which routes enter the index", () => {

        test("skips routes whose handler is a plain function (not a controller action) without error", () => {
            // A plain-handler route has no controllerClass; build must tolerate it
            // (skip via the isControllerActionReference guard) and still index any
            // genuine action routes alongside it.
            const index = ControllerActionRouteIndex.build([
                createRouteDefinition(HttpMethod.GET, "/health"),
                actionRoute(HttpMethod.GET, "/invoices/:id", InvoiceController, "show", { name: "invoices.show" }),
            ]);

            expect(index.requireByAction(asServiceConstructor(InvoiceController), "show").path).toBe("/invoices/:id");
        });

        test("an index built from only plain-handler routes resolves no action — every lookup is unknown", () => {
            const index = ControllerActionRouteIndex.build([
                createRouteDefinition(HttpMethod.GET, "/health"),
            ]);

            expect(() => index.requireByAction(asServiceConstructor(InvoiceController), "show"))
                .toThrow(UnknownRouteActionError);
        });
    });

    describe("resolved entry name (prefix merged with own name)", () => {

        test("merges a group namePrefix with the route's own name into the entry's resolved name", () => {
            const index = ControllerActionRouteIndex.build([
                actionRoute(HttpMethod.GET, "/admin/users/:id", UserController, "show", {
                    namePrefix: "admin",
                    name: "users.show",
                }),
            ]);

            expect(index.requireByAction(asServiceConstructor(UserController), "show").name).toBe("admin.users.show");
        });

        test("an action route with no name yields an empty-string entry name (an unnamed action is still addressable by action)", () => {
            // RouteName.merge(null, null) is null, which build coalesces to "".
            // The route has no name, but action() can still resolve it by reference.
            const index = ControllerActionRouteIndex.build([
                actionRoute(HttpMethod.GET, "/invoices/:id", InvoiceController, "show"),
            ]);

            expect(index.requireByAction(asServiceConstructor(InvoiceController), "show").name).toBe("");
        });
    });
});
