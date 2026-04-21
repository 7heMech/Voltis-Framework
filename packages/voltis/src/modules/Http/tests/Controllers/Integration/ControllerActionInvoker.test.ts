import { describe, expect, test } from "bun:test";
import { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ClassMetadata } from "@voltis/modules/Container/Types/ClassMetadata";
import type { DependencyMap } from "@voltis/modules/Container/Types/DependencyMap";
import { Context } from "@voltis/modules/Http/Context";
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
    public async index(context: Context): Promise<void>
    {
        context.response.text("hello");
    }

    public async show(context: Context): Promise<void>
    {
        context.response.text(`id-${context.request.params.id ?? "unknown"}`);
    }
}

class ControllerWithoutMetadata extends Controller
{
    public async index(context: Context): Promise<void>
    {
        context.response.text("no-metadata");
    }
}

function buildContainerWithControllerMetadata(
    controllerClass: typeof HelloController,
    methodParameters: ReadonlyMap<string, readonly import("@voltis/modules/Container/Types/ParameterMetadata").ParameterMetadata[]>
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
    controllerClass: typeof HelloController | typeof ControllerWithoutMetadata,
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
});
