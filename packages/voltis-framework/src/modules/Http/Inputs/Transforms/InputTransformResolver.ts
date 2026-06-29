import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { InputTransform, InputTransformReference } from "@voltis/modules/Http/Inputs/Transforms/InputTransform";

// Resolves an input-transform class reference to a concrete instance through the
// service container, so a userland transform may declare injected dependencies and
// still be constructed correctly. Instances are cached by class identity for the
// resolver's lifetime — transforms are stateless singletons, so resolving the same
// reference twice returns the same instance and the container is consulted at most
// once per reference. Resolution passes no request-scoped store, so an injected
// dependency is resolved once and captured for the app's lifetime — a transform must
// inject only application-lifetime singletons, never request-scoped services (unlike
// a per-request controller). Mirrors how `GlobalExceptionResolver` resolves handler
// classes through the container.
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

        const transform = await this.serviceContainer.resolve(reference);

        this.resolvedTransforms.set(reference, transform);

        return transform;
    }
}
