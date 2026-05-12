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

    /**
     * Register a rule class under a userland-facing name.
     *
     * Throws when `name` is already registered. Duplicate registration
     * almost always indicates a misconfiguration — two service
     * providers binding the same name, or a userland rule colliding
     * with a future built-in — and silently overwriting the first
     * registration would make the resulting wrong-rule behaviour very
     * hard to debug. Failing loud at boot (when service providers
     * run) surfaces the problem at the moment it's easiest to fix.
     */
    public register(name: string, ruleClass: RuleClass): void
    {
        if (this.classes.has(name))
        {
            throw new Error(
                `A validation rule is already registered under the name '${name}'. ` +
                "Duplicate rule names are not allowed — rename the new rule or remove the previous registration."
            );
        }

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
