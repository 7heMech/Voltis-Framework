import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";
import type { Context } from "@voltis/modules/Http/Context";
import type { ControllerActionReference } from "@voltis/modules/Http/Controllers/ControllerActionReference";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";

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
    ): Promise<HttpResponse>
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

        const awaitedResult = methodResult instanceof Promise
            ? await methodResult
            : methodResult;

        // An action has two valid shapes: return an HttpResponse (recommended) or
        // return void (when the action genuinely has no response body to produce).
        // When void is returned the framework synthesises a fresh empty HttpResponse
        // — `context.response` mutations are intentionally NOT used as a fallback,
        // so the "mutate context.response and forget to return" anti-pattern drops
        // its mutations visibly instead of silently shipping an empty response with
        // the user's payload missing. See BoundControllerActions for the full contract.
        if (awaitedResult === undefined)
        {
            return new HttpResponse();
        }

        // Anything else is a bypass of the type system — methods reached via an
        // untyped cast, dynamically-attached methods, inherited methods whose types
        // were invisible to the extractor, or actions whose declared return type is
        // `any`. Throw a clear error so the bug surfaces loudly.
        if (!(awaitedResult instanceof HttpResponse))
        {
            throw new Error(
                `Controller action '${controllerActionReference.controllerClass.name}.${controllerActionReference.methodName}' must either return an HttpResponse ` +
                `(e.g. \`return context.response.json(...)\`) or return nothing. ` +
                `Received '${typeof awaitedResult}' instead.`
            );
        }

        return awaitedResult;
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
