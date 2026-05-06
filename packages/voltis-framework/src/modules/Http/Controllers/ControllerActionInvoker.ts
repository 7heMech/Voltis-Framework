import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { Context } from "@voltis/modules/Http/Context";
import type { ControllerActionReference } from "@voltis/modules/Http/Controllers/ControllerActionReference";
import type { ControllerExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/ControllerExceptionHandler";
import type { ControllerExceptionHandlerConstructor } from "@voltis/modules/Http/Controllers/Controller";
import { AlreadyReportedError } from "@voltis/modules/ExceptionHandling/AlreadyReportedError";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import { assertHandlerResponseIsContextResponse } from "@voltis/modules/Http/ExceptionHandling/assertHandlerResponseIsContextResponse";
import { writeExceptionReport } from "@voltis/modules/Http/ExceptionHandling/writeExceptionReport";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";

const frameworkProvidedTypeNames: ReadonlySet<string> = new Set(["Context", "RouteContext"]);

type ControllerClassWithHandler = ServiceConstructor & {
    readonly exceptionHandler?: ControllerExceptionHandlerConstructor;
};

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
                `Controller '${readConstructorName(controllerActionReference.controllerClass)}' does not have a method named '${controllerActionReference.methodName}'.`
            );
        }

        try
        {
            const methodResult = (controllerMethod as (...args: unknown[]) => unknown).apply(
                controllerInstance,
                methodArguments
            );

            const awaitedResult = methodResult instanceof Promise
                ? await methodResult
                : methodResult;

            // Every action must return `context.response`. The BoundControllerActions
            // type filter rejects void-returning methods at compile time, but the runtime
            // guard covers bypass paths — methods reached through untyped casts, `any`
            // returns, dynamically-attached methods, inherited methods whose types were
            // invisible to the extractor, or forgotten returns in otherwise well-typed
            // code. See BoundControllerActions for the full contract.
            if (awaitedResult === undefined)
            {
                throw new Error(
                    `Controller action '${readConstructorName(controllerActionReference.controllerClass)}.${controllerActionReference.methodName}' did not return an HttpResponse. ` +
                    "Every action must return `context.response` (e.g. `return context.response.json(...)`); " +
                    "for empty responses use `context.response.empty()` (204 by default) or `context.response.noContent()`. " +
                    "A forgotten `return` is the most likely cause."
                );
            }

            if (!(awaitedResult instanceof HttpResponse))
            {
                throw new Error(
                    `Controller action '${readConstructorName(controllerActionReference.controllerClass)}.${controllerActionReference.methodName}' must return \`context.response\` ` +
                    `(e.g. \`return context.response.json(...)\`, or \`return context.response.empty()\` for 204 No Content). ` +
                    `Received '${typeof awaitedResult}' instead.`
                );
            }

            if (awaitedResult !== context.response)
            {
                throw new Error(
                    `Controller action '${readConstructorName(controllerActionReference.controllerClass)}.${controllerActionReference.methodName}' returned a different HttpResponse instance than \`context.response\`. ` +
                    "Every request has a single response object (`context.response`) and actions must return it. " +
                    "Constructing a fresh `HttpResponse` and returning it would silently strip framework decorators such as CORS headers — " +
                    "copy your data onto `context.response` instead (e.g. `context.response.setStatus(...).setBody(...)`)."
                );
            }

            return awaitedResult;
        }
        catch (error)
        {
            const ControllerClass = controllerActionReference.controllerClass as ControllerClassWithHandler;
            const HandlerClass = ControllerClass.exceptionHandler;

            if (HandlerClass !== undefined)
            {
                const handler: ControllerExceptionHandler = await this.serviceContainer.resolve(
                    HandlerClass,
                    requestScopedInstanceStore
                );

                // Render and report are independent. report() always runs
                // first when the handler matches — it describes what to log
                // and is decoupled from whether render() produces a
                // response. The single-log-entry rule across layers is
                // preserved by AlreadyReportedError, which signals to the
                // kernel that downstream layers must skip their report.
                const report = handler.report(error, context);
                writeExceptionReport(report, context);

                const handlerResponse = await handler.render(error, context);

                if (handlerResponse !== null)
                {
                    // Mirrors the success-path guard above on the controller
                    // action's return value: a fresh HttpResponse silently
                    // bypasses framework decorators (CORS, response middleware)
                    // and — in the global handler path — would be dropped
                    // entirely by the kernel. Fail loudly here so the
                    // misbehaving handler is easy to find.
                    assertHandlerResponseIsContextResponse(
                        handlerResponse,
                        context.response,
                        `Controller exception handler '${readConstructorName(HandlerClass)}.render()'`
                    );
                    return handlerResponse;
                }

                throw new AlreadyReportedError(error);
            }

            throw error;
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
