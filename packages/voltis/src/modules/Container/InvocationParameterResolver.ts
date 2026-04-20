import { CircularDependencyDetector } from "@voltis/modules/Container/CircularDependencyDetector";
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

// TODO: Currently only used by ControllerActionInvoker. When jobs, console commands, or
// other dispatchable surfaces are added, create a dedicated invoker for each surface
// (e.g. JobActionInvoker, ConsoleCommandInvoker) that implements its own
// FrameworkParameterProvider callback (providing JobContext, CommandContext etc.) and
// reuses this resolver for the remaining DI-resolved parameters.
export class InvocationParameterResolver
{
    private readonly dependencyResolver: DependencyResolver;

    public constructor(options: InvocationParameterResolverOptions)
    {
        this.dependencyResolver = options.dependencyResolver;
    }

    public async resolveMethodParameters(resolveArguments: ResolveMethodParametersArguments): Promise<unknown[]>
    {
        const parameterMetadataList = resolveArguments.owningClassMetadata.methodParameters.get(
            resolveArguments.methodName
        );

        if (parameterMetadataList === undefined)
        {
            return [];
        }

        const circularDependencyDetector = new CircularDependencyDetector();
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
                await this.dependencyResolver.resolveParameter(
                    parameterMetadata,
                    resolveArguments.owningClassMetadata,
                    { requestScopedInstanceStore: resolveArguments.requestScopedInstanceStore },
                    circularDependencyDetector
                )
            );
        }

        return resolvedArguments;
    }
}
