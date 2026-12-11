import { RequestScopedResolutionWithoutStoreError } from "#voltis/modules/Container/Errors/RequestScopedResolutionWithoutStoreError";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";
import { RequestScopedTransformDependencyError } from "#voltis/modules/Http/Inputs/Transforms/Errors/RequestScopedTransformDependencyError";
import type { InputTransform, InputTransformReference } from "#voltis/modules/Http/Inputs/Transforms/InputTransform";

/**
 * Resolves an input-transform class reference to an instance through
 * the service container, so a transform of the application's own may
 * declare constructor dependencies. An instance is kept by class
 * identity for the resolver's lifetime: a transform is built once, at
 * the first request that runs it, and reused by every request after.
 *
 * Because the instance outlives the request that built it, the
 * resolution passes no per-request store, and a transform can take only
 * services that live as long as the application. The kernel resolves
 * transforms while it handles a request, inside that request's scope,
 * where the container refuses to build a request-scoped service with no
 * store. That refusal is rethrown here as
 * `RequestScopedTransformDependencyError`, which names the transform.
 * A transient dependency is not refused: it is built once with the
 * transform and kept with it.
 */
export class InputTransformResolver
{
    private readonly serviceContainer: ServiceContainer;
    private readonly resolvedTransforms: Map<InputTransformReference, InputTransform>;

    public constructor(serviceContainer: ServiceContainer)
    {
        this.serviceContainer = serviceContainer;
        this.resolvedTransforms = new Map<InputTransformReference, InputTransform>();
    }

    public async resolve(reference: InputTransformReference): Promise<InputTransform>
    {
        const cachedTransform = this.resolvedTransforms.get(reference);

        if (cachedTransform !== undefined)
        {
            return cachedTransform;
        }

        const transform = await this.buildTransform(reference);

        this.resolvedTransforms.set(reference, transform);

        return transform;
    }

    private async buildTransform(reference: InputTransformReference): Promise<InputTransform>
    {
        try
        {
            return await this.serviceContainer.resolve(reference);
        }
        catch (resolutionFailure)
        {
            if (resolutionFailure instanceof RequestScopedResolutionWithoutStoreError)
            {
                throw new RequestScopedTransformDependencyError(readConstructorName(reference), resolutionFailure);
            }

            throw resolutionFailure;
        }
    }
}
