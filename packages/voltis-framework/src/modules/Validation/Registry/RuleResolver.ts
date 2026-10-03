import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";
import type { RuleRegistry } from "@voltis/modules/Validation/Registry/RuleRegistry";

/**
 * Bridges the `RuleRegistry` (name → class) and the `ServiceContainer`
 * (class → instance with DI satisfied). Field validators capture
 * deferred references at chain time (`.rule('uniqueEmail', { ... })`);
 * the schema's resolver function ends up calling this class at
 * validation time to materialise each one.
 *
 * Inside a live request scope the rule resolves against that request's
 * store, so a request-scoped service its constructor takes is the
 * request's own instance, exactly as for a controller. Outside one —
 * a frameless command, or a callback that outlived its request — it
 * resolves without a store.
 *
 * The resolver also calls `configure(params)` on the instance after
 * resolution so the rule receives the per-call parameters supplied at
 * the chain site.
 */
export class RuleResolver
{
    private readonly registry: RuleRegistry;
    private readonly container: ServiceContainer;

    public constructor(registry: RuleRegistry, container: ServiceContainer)
    {
        this.registry = registry;
        this.container = container;
    }

    public async resolve(name: string, parameters: Record<string, unknown>): Promise<ValidationRule<unknown>>
    {
        const ruleClass = this.registry.classFor(name);
        const instance = await this.container.resolve(ruleClass, this.findLiveRequestStore()) as ValidationRule<unknown>;
        instance.configure?.(parameters);
        return instance;
    }

    private findLiveRequestStore(): RequestScopedInstanceStore | undefined
    {
        // `hasActiveFrame()` is true only while the scope's store is
        // undisposed; `currentFrame()` alone would also return the frame
        // of a request that has already ended.
        if (RequestScope.hasActiveFrame() === false)
        {
            return undefined;
        }

        return RequestScope.currentFrame()?.requestScopedInstanceStore;
    }
}
