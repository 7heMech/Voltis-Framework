import type { DependencyResolver } from "@voltis/modules/Container/DependencyResolver";
import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ClassMetadata } from "@voltis/modules/Container/Types/ClassMetadata";
import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";

export type FrameworkParameterProvider = (parameterMetadata: ParameterMetadata) => unknown;

export type InvocationParameterResolverOptions = {
    readonly dependencyResolver: DependencyResolver;
};

export type ResolveMethodParametersArguments = {
    readonly owningClassMetadata: ClassMetadata;
    readonly methodName: string;
    readonly frameworkParameterProvider: FrameworkParameterProvider;
    readonly requestScopedInstanceStore?: RequestScopedInstanceStore;
};

// Each dispatchable surface owns a dedicated invoker that implements its own
// FrameworkParameterProvider callback and reuses this resolver for the remaining
// DI-resolved parameters — ControllerActionInvoker (HTTP, providing Context) and
// ConsoleCommandInvoker (console, providing Input/CommandContext/ConsoleIo).
// TODO: add a JobActionInvoker (providing JobContext) when the Job runtime module lands.
export class InvocationParameterResolver
{
    private readonly dependencyResolver: DependencyResolver;

    public constructor(options: InvocationParameterResolverOptions)
    {
        this.dependencyResolver = options.dependencyResolver;
    }

    // Returns `null` when the owning class has no parameter metadata recorded for the
    // requested method (e.g. the method is inherited from a base class the
    // MethodParameterExtractor did not scan). Returning `null` here, rather than an empty
    // array, lets the caller distinguish "no arguments" from "metadata missing" and apply
    // a safe fallback (e.g. invoking a controller action with just the framework Context)
    // instead of silently dropping every argument.
    public async resolveMethodParameters(resolveArguments: ResolveMethodParametersArguments): Promise<unknown[] | null>
    {
        const parameterMetadataList = resolveArguments.owningClassMetadata.methodParameters.get(
            resolveArguments.methodName
        );

        if (parameterMetadataList === undefined)
        {
            return null;
        }

        const resolvedArguments: unknown[] = [];

        for (const parameterMetadata of parameterMetadataList)
        {
            const frameworkProvidedValue = resolveArguments.frameworkParameterProvider(parameterMetadata);

            if (frameworkProvidedValue !== undefined)
            {
                resolvedArguments.push(frameworkProvidedValue);
                continue;
            }

            resolvedArguments.push(
                await this.dependencyResolver.resolveInvocationParameter(
                    parameterMetadata,
                    resolveArguments.owningClassMetadata,
                    { requestScopedInstanceStore: resolveArguments.requestScopedInstanceStore }
                )
            );
        }

        return resolvedArguments;
    }
}
