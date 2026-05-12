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
        const instance = await this.container.resolve(ruleClass) as ValidationRule<unknown>;
        instance.configure?.(parameters);
        return instance;
    }
}
