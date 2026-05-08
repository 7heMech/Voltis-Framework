import type { ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";

/**
 * A factory function that produces a fresh `ValidationRule` from a set of
 * caller-supplied parameters.
 *
 * Phase 2 will widen the parameter type and use this to implement
 * `v.string().rule('unique', { table: 'users', column: 'email' })`.
 */
export type RuleFactory = (parameters: Record<string, unknown>) => ValidationRule<unknown>;

/**
 * Singleton registry for named, reusable rules contributed by userland.
 *
 * Phase 1 ships the registry empty — `register` and `resolve` work, but no
 * call site uses it yet. The placement is deliberate: registering it with
 * the DI container in Phase 1 means userland service providers can already
 * resolve and bind rules even before the field-level `.rule(name, params)`
 * chain method is wired up in Phase 2.
 */
export class RuleRegistry
{
    private readonly factories: Map<string, RuleFactory>;

    public constructor()
    {
        this.factories = new Map();
    }

    public register(name: string, factory: RuleFactory): void
    {
        this.factories.set(name, factory);
    }

    public resolve(name: string, parameters: Record<string, unknown> = {}): ValidationRule<unknown>
    {
        const factory = this.factories.get(name);

        if (factory === undefined)
        {
            throw new Error(`No validation rule registered under the name '${name}'.`);
        }

        return factory(parameters);
    }

    public has(name: string): boolean
    {
        return this.factories.has(name);
    }
}
