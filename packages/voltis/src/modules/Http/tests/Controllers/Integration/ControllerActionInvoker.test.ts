import { describe, expect, test } from "bun:test";
import { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ClassMetadata } from "@voltis/modules/Container/Types/ClassMetadata";
import type { DependencyMap } from "@voltis/modules/Container/Types/DependencyMap";
import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { Context } from "@voltis/modules/Http/Context";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { ControllerActionInvoker } from "@voltis/modules/Http/Controllers/ControllerActionInvoker";
import {
    controllerActionReferenceBrand,
} from "@voltis/modules/Http/Controllers/ControllerActionReference";
import type { ControllerActionReference } from "@voltis/modules/Http/Controllers/ControllerActionReference";
import { Controller } from "@voltis/modules/Http/Controllers/Controller";
import {
    createTestClassMetadata,
    createTestParameterMetadata,
} from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

class HelloController extends Controller
{
    public async index(context: Context): Promise<HttpResponse>
    {
        return context.response.text("hello");
    }

    public async show(context: Context): Promise<HttpResponse>
    {
        return context.response.text(`id-${context.request.params.id ?? "unknown"}`);
    }
}

class ControllerWithoutMetadata extends Controller
{
    public async index(context: Context): Promise<HttpResponse>
    {
        return context.response.text("no-metadata");
    }
}

// Simulates a real userland pattern where a base controller defines an action
// (e.g. `handle`) that subclasses inherit without redeclaring. The MethodParameterExtractor
// only scans methods declared directly in the subclass's AST node, so the subclass's
// ClassMetadata.methodParameters will not contain an entry for the inherited `handle` key.
abstract class BaseHandlerController extends Controller
{
    public async handle(context: Context): Promise<HttpResponse>
    {
        return context.response.text("base-handled");
    }
}

class InheritingController extends BaseHandlerController
{
    public async directAction(context: Context): Promise<HttpResponse>
    {
        return context.response.text(`direct-${context.request.params.id ?? "none"}`);
    }
}

function buildContainerWithControllerMetadata(
    controllerClass: ServiceConstructor,
    methodParameters: ReadonlyMap<string, readonly ParameterMetadata[]>
): ServiceContainer
{
    const controllerMetadata: ClassMetadata = createTestClassMetadata({
        className: controllerClass.name,
        classKey: `modules/Hello/${controllerClass.name}.ts#${controllerClass.name}`,
        filePath: `modules/Hello/${controllerClass.name}.ts`,
        methodParameters: methodParameters,
    });

    const dependencyMap: DependencyMap = new Map([[controllerMetadata.classKey, controllerMetadata]]);
    const classNameIndex = new Map([[controllerClass.name, [controllerMetadata.classKey]]]);

    return new ServiceContainer({
        basePath: process.cwd(),
        dependencyMap: dependencyMap,
        classNameIndex: classNameIndex,
    });
}

function buildContainerWithoutMetadata(): ServiceContainer
{
    return new ServiceContainer({
        basePath: process.cwd(),
        dependencyMap: new Map(),
        classNameIndex: new Map(),
    });
}

function createActionReference(
    controllerClass: ServiceConstructor,
    methodName: string
): ControllerActionReference
{
    return {
        [controllerActionReferenceBrand]: true,
        controllerClass: controllerClass,
        methodName: methodName,
    };
}

function createRequestContext(path: string): Context
{
    return Context.create(new Request(`https://voltis.test${path}`));
}

describe("ControllerActionInvoker integration", () => {
    describe("framework-provided parameters", () => {
        test("injects the current request Context for a parameter typed as Context", async () => {
            const methodParameters = new Map([
                [
                    "index",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(HelloController, methodParameters);
            container.registerFrameworkSingleton(HelloController, new HelloController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/hello");

            await invoker.invoke(
                createActionReference(HelloController, "index"),
                context,
                container.createRequestScopedInstanceStore()
            );

            expect(await context.response.toBunResponse().text()).toBe("hello");
        });

        test("resolves controller methods that read request params via context.request.params", async () => {
            const methodParameters = new Map([
                [
                    "show",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(HelloController, methodParameters);
            container.registerFrameworkSingleton(HelloController, new HelloController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/hello/unknown");

            await invoker.invoke(
                createActionReference(HelloController, "show"),
                context,
                container.createRequestScopedInstanceStore()
            );

            expect(await context.response.toBunResponse().text()).toBe("id-unknown");
        });
    });

    describe("fallback when the controller has no metadata in the dependency map", () => {
        test("passes only the Context as argument when no method parameter metadata exists", async () => {
            const container = buildContainerWithoutMetadata();
            container.registerFrameworkSingleton(ControllerWithoutMetadata, new ControllerWithoutMetadata());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/no-meta");

            await invoker.invoke(
                createActionReference(ControllerWithoutMetadata, "index"),
                context,
                container.createRequestScopedInstanceStore()
            );

            expect(await context.response.toBunResponse().text()).toBe("no-metadata");
        });
    });

    describe("fallback when the controller has metadata but the action method is missing from it", () => {
        // Regression for a bug where metadata was present for the controller class but the
        // specific action name was absent from ClassMetadata.methodParameters (the common
        // cause being an action inherited from a base class — MethodParameterExtractor
        // only scans methods declared directly on the child's AST node).
        //
        // Previously, the invocation parameter resolver returned [] in this case, and the
        // controller action was invoked with zero arguments — silently dropping the
        // framework Context and crashing any action expecting it.
        test("passes only the Context as argument for an inherited action that is not in the child's methodParameters map", async () => {
            // Mimics the real extractor behaviour: only methods declared directly on
            // InheritingController (directAction) are recorded; `handle` is inherited from
            // BaseHandlerController and therefore has no entry here.
            const methodParameters = new Map<string, readonly ParameterMetadata[]>([
                [
                    "directAction",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(InheritingController, methodParameters);
            container.registerFrameworkSingleton(InheritingController, new InheritingController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/inherited");

            await invoker.invoke(
                createActionReference(InheritingController, "handle"),
                context,
                container.createRequestScopedInstanceStore()
            );

            expect(await context.response.toBunResponse().text()).toBe("base-handled");
        });

        test("still uses recorded metadata for directly-declared actions on the same controller (does not over-fallback)", async () => {
            const methodParameters = new Map<string, readonly ParameterMetadata[]>([
                [
                    "directAction",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(InheritingController, methodParameters);
            container.registerFrameworkSingleton(InheritingController, new InheritingController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/inherited/direct?id=42");

            await invoker.invoke(
                createActionReference(InheritingController, "directAction"),
                context,
                container.createRequestScopedInstanceStore()
            );

            expect(await context.response.toBunResponse().text()).toBe("direct-none");
        });

        test("falls back to [Context] for a known controller when methodParameters is an empty map (pathological metadata)", async () => {
            // Covers the degenerate case where the extractor produced an entry for the
            // class but no method metadata at all — callers must still receive Context
            // rather than a zero-argument call.
            const container = buildContainerWithControllerMetadata(
                HelloController,
                new Map<string, readonly ParameterMetadata[]>()
            );
            container.registerFrameworkSingleton(HelloController, new HelloController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/hello");

            await invoker.invoke(
                createActionReference(HelloController, "index"),
                context,
                container.createRequestScopedInstanceStore()
            );

            expect(await context.response.toBunResponse().text()).toBe("hello");
        });
    });

    describe("error handling", () => {
        test("throws with a clear error when the referenced method does not exist on the controller", async () => {
            const container = buildContainerWithoutMetadata();
            container.registerFrameworkSingleton(ControllerWithoutMetadata, new ControllerWithoutMetadata());

            const invoker = new ControllerActionInvoker(container);

            await expect(
                invoker.invoke(
                    createActionReference(ControllerWithoutMetadata, "missingMethod"),
                    createRequestContext("/missing"),
                    container.createRequestScopedInstanceStore()
                )
            ).rejects.toThrow(/does not have a method named 'missingMethod'/);
        });
    });

    describe("return contract (HttpResponse or void)", () => {
        // Actions have two equally-valid shapes: (a) return an HttpResponse explicitly,
        // (b) return nothing and mutate `context.response` directly. The invoker must
        // produce the same final response for both shapes, falling back to the mutated
        // context response when the action returns void.
        class VoidReturningController extends Controller
        {
            // Deliberately declared to return void — this is the "mutation-only" shape.
            // The invoker must still surface the mutated `context.response`.
            public async index(context: Context): Promise<void>
            {
                context.response.text("void-returning");
            }
        }

        class ExplicitReturnController extends Controller
        {
            public async index(context: Context): Promise<HttpResponse>
            {
                return context.response.text("explicit-returning");
            }
        }

        class MisbehavingController extends Controller
        {
            // Intentionally returns something that isn't an HttpResponse. Cast through
            // `as unknown as HttpResponse` would normally be needed to satisfy the
            // type, but we invoke via the framework's untyped action-reference path to
            // confirm the invoker's runtime guard catches the bypass.
            public async index(_context: Context): Promise<HttpResponse>
            {
                return { not: "a response" } as unknown as HttpResponse;
            }
        }

        test("action returning void makes the invoker fall back to the mutated context.response", async () => {
            const methodParameters = new Map([
                [
                    "index",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(VoidReturningController, methodParameters);
            container.registerFrameworkSingleton(VoidReturningController, new VoidReturningController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/void");

            const result = await invoker.invoke(
                createActionReference(VoidReturningController, "index"),
                context,
                container.createRequestScopedInstanceStore()
            );

            expect(result).toBe(context.response);
            expect(await context.response.toBunResponse().text()).toBe("void-returning");
        });

        test("action returning an HttpResponse explicitly is used as-is (and equals context.response for chained responses)", async () => {
            const methodParameters = new Map([
                [
                    "index",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(ExplicitReturnController, methodParameters);
            container.registerFrameworkSingleton(ExplicitReturnController, new ExplicitReturnController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/explicit");

            const result = await invoker.invoke(
                createActionReference(ExplicitReturnController, "index"),
                context,
                container.createRequestScopedInstanceStore()
            );

            expect(result).toBeInstanceOf(HttpResponse);
            expect(await result.toBunResponse().text()).toBe("explicit-returning");
        });

        test("action returning something that is neither HttpResponse nor void throws a clear runtime error", async () => {
            const methodParameters = new Map([
                [
                    "index",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(MisbehavingController, methodParameters);
            container.registerFrameworkSingleton(MisbehavingController, new MisbehavingController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/broken");

            await expect(invoker.invoke(
                createActionReference(MisbehavingController, "index"),
                context,
                container.createRequestScopedInstanceStore()
            )).rejects.toThrow(/must either return an HttpResponse .* or return nothing and mutate/);
        });
    });
});
