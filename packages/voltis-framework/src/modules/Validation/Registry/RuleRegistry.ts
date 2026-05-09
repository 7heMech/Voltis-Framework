import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";

export type RuleClass = ServiceConstructor<ValidationRule<unknown>>;

/**
 * Singleton registry mapping userland rule names to the class
 * constructors that implement them. The resolution path
 * (`name → class → DI-resolved instance → configure(params)`) is owned
 * by the `RuleResolver` — this class is just the registry.
 *
 * Rules are typically registered once at boot from a service provider:
 *
 * ```ts
 * public override async boot(container: ServiceContainer): Promise<void>
 * {
 *     container.bind(UniqueEmailRule);
 *     const registry = await container.resolve<RuleRegistry>("RuleRegistry");
 *     registry.register("uniqueEmail", UniqueEmailRule);
 * }
 * ```
 *
 * For convenience, `v.extend(name, RuleClass)` is also provided as a
 * shorter alternative when service-provider wiring isn't required.
 */
export class RuleRegistry
{
    private readonly classes: Map<string, RuleClass>;

    public constructor()
    {
        this.classes = new Map();
    }

    public register(name: string, ruleClass: RuleClass): void
    {
        this.classes.set(name, ruleClass);
    }

    public classFor(name: string): RuleClass
    {
        const ruleClass = this.classes.get(name);

        if (ruleClass === undefined)
        {
            throw new Error(`No validation rule registered under the name '${name}'.`);
        }

        return ruleClass;
    }

    public has(name: string): boolean
    {
        return this.classes.has(name);
    }
}
