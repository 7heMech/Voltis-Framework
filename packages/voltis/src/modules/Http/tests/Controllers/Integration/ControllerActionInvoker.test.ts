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
        // An action has two valid shapes: return an HttpResponse (recommended) or
        // return void (for actions that genuinely have no response body to produce).
        // Crucially, void returns produce a *fresh* empty HttpResponse — context.response
        // mutations are deliberately NOT used as a fallback. This is the forcing
        // function that breaks the "mutate-and-forget-return" anti-pattern: if you
        // mutated context.response but forgot to return it, your mutations are
        // visibly missing from the final response, surfacing the bug immediately.
        class ExplicitReturnController extends Controller
        {
            public async index(context: Context): Promise<HttpResponse>
            {
                return context.response.text("explicit-returning");
            }
        }

        class FreshResponseController extends Controller
        {
            // Locks in that the invoker honours the action's actual return value,
            // not ambient context.response state. This matters because an action
            // that sets headers on context.response and then returns a fresh
            // HttpResponse would otherwise silently lose those mutations.
            public async index(_context: Context): Promise<HttpResponse>
            {
                const fresh = new HttpResponse();
                fresh.setHeader("X-From-Fresh-Instance", "yes");
                return fresh.text("fresh-body");
            }
        }

        class DeliberateVoidController extends Controller
        {
            // Models an action that genuinely has no response body — e.g. a
            // fire-and-forget trigger or a webhook acknowledgement. Declared as
            // Promise<void>, does not touch context.response.
            public async index(_context: Context): Promise<void>
            {
                // no response body
            }
        }

        class MutateWithoutReturnController extends Controller
        {
            // The footgun: action declared void mutates context.response and
            // forgets to return it. Under the old "fall back to context.response"
            // rule, this silently shipped the mutated payload. Under the new
            // contract, the framework ignores the mutations and produces a fresh
            // empty response — making the bug visible to whoever hits the endpoint.
            public async index(context: Context): Promise<void>
            {
                context.response.text("mutations-that-should-be-ignored");
                context.response.setHeader("X-Silently-Dropped", "yes");
            }
        }

        class MisbehavingController extends Controller
        {
            // Intentionally returns something that is neither HttpResponse nor void.
            // We cast through `unknown` to bypass the compile-time type guard; the
            // runtime check in ControllerActionInvoker still catches this.
            public async index(_context: Context): Promise<HttpResponse>
            {
                return { not: "a response" } as unknown as HttpResponse;
            }
        }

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

        test("action returning a fresh HttpResponse instance is honoured (not context.response)", async () => {
            const methodParameters = new Map([
                [
                    "index",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(FreshResponseController, methodParameters);
            container.registerFrameworkSingleton(FreshResponseController, new FreshResponseController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/fresh");

            const result = await invoker.invoke(
                createActionReference(FreshResponseController, "index"),
                context,
                container.createRequestScopedInstanceStore()
            );

            expect(result).toBeInstanceOf(HttpResponse);
            expect(result).not.toBe(context.response);
            expect(result.headers.get("X-From-Fresh-Instance")).toBe("yes");
            expect(await result.toBunResponse().text()).toBe("fresh-body");
        });

        test("deliberate void-returning action produces a fresh empty HttpResponse (200, empty body)", async () => {
            const methodParameters = new Map([
                [
                    "index",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(DeliberateVoidController, methodParameters);
            container.registerFrameworkSingleton(DeliberateVoidController, new DeliberateVoidController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/void");

            const result = await invoker.invoke(
                createActionReference(DeliberateVoidController, "index"),
                context,
                container.createRequestScopedInstanceStore()
            );

            expect(result).toBeInstanceOf(HttpResponse);
            expect(result).not.toBe(context.response);
            expect(await result.toBunResponse().text()).toBe("");
        });

        test("action that mutates context.response but forgets to return drops its mutations (returns a fresh empty HttpResponse)", async () => {
            // Critical regression guard for the "mutate-and-forget-return"
            // anti-pattern. Under the old contract this silently succeeded with
            // the user's payload; now the mutations are visibly dropped so the
            // bug is surfaced on the very first request to the endpoint.
            const methodParameters = new Map([
                [
                    "index",
                    [createTestParameterMetadata({ name: "context", declaredTypeName: "Context" })],
                ],
            ]);
            const container = buildContainerWithControllerMetadata(MutateWithoutReturnController, methodParameters);
            container.registerFrameworkSingleton(MutateWithoutReturnController, new MutateWithoutReturnController());

            const invoker = new ControllerActionInvoker(container);
            const context = createRequestContext("/mutate-then-forget");

            const result = await invoker.invoke(
                createActionReference(MutateWithoutReturnController, "index"),
                context,
                container.createRequestScopedInstanceStore()
            );

            // The user's mutations on context.response happened, but the invoker
            // returns a fresh HttpResponse — so the mutated state doesn't reach
            // the final response.
            expect(result).toBeInstanceOf(HttpResponse);
            expect(result).not.toBe(context.response);
            expect(await result.toBunResponse().text()).toBe("");
            expect(result.headers.get("X-Silently-Dropped")).toBeNull();

            // Sanity check: the mutation itself did still happen on context.response
            // — we just ignore it. This proves the test is actually exercising the
            // footgun rather than failing to mutate in the first place.
            expect(await context.response.toBunResponse().text()).toBe("mutations-that-should-be-ignored");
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
            )).rejects.toThrow(/must either return an HttpResponse .* or return nothing/);
        });
    });
});
