import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";
import type { Context } from "@voltis/modules/Http/Context";
import type { ControllerActionReference } from "@voltis/modules/Http/Controllers/ControllerActionReference";

const frameworkProvidedTypeNames: ReadonlySet<string> = new Set(["Context", "RouteContext"]);

export class ControllerActionInvoker
{
    private readonly serviceContainer: ServiceContainer;

    public constructor(serviceContainer: ServiceContainer)
    {
        this.serviceContainer = serviceContainer;
    }

    public async invoke(
        controllerActionReference: ControllerActionReference,
        context: Context,
        requestScopedInstanceStore: RequestScopedInstanceStore
    ): Promise<void>
    {
        const controllerInstance = await this.serviceContainer.resolve(
            controllerActionReference.controllerClass,
            requestScopedInstanceStore
        );

        const invocationParameterResolver = this.serviceContainer.getInvocationParameterResolver();
        const controllerClassMetadata = this.serviceContainer.findClassMetadataByConstructor(
            controllerActionReference.controllerClass
        );

        // If the class has no metadata at all, or metadata exists but the specific method
        // is missing from it (e.g. the action is inherited from a base class the extractor
        // did not scan), fall back to invoking the action with the framework Context alone.
        // Returning an empty argument list here would silently drop context and crash any
        // controller action expecting it.
        const resolvedMethodArguments = controllerClassMetadata === null
            ? null
            : await invocationParameterResolver.resolveMethodParameters({
                owningClassMetadata: controllerClassMetadata,
                methodName: controllerActionReference.methodName,
                frameworkParameterProvider: (parameterMetadata) => this.provideFrameworkParameter(
                    parameterMetadata,
                    context
                ),
                requestScopedInstanceStore: requestScopedInstanceStore,
            });

        const methodArguments = resolvedMethodArguments ?? [context];

        const controllerMethod = (controllerInstance as Record<string, unknown>)[controllerActionReference.methodName];

        if (typeof controllerMethod !== "function")
        {
            throw new Error(
                `Controller '${controllerActionReference.controllerClass.name}' does not have a method named '${controllerActionReference.methodName}'.`
            );
        }

        const methodResult = (controllerMethod as (...args: unknown[]) => unknown).apply(
            controllerInstance,
            methodArguments
        );

        if (methodResult instanceof Promise)
        {
            await methodResult;
        }
    }

    private provideFrameworkParameter(parameterMetadata: ParameterMetadata, context: Context): unknown
    {
        if (parameterMetadata.declaredTypeName === null)
        {
            return undefined;
        }

        if (frameworkProvidedTypeNames.has(parameterMetadata.declaredTypeName))
        {
            return context;
        }

        return undefined;
    }
}
