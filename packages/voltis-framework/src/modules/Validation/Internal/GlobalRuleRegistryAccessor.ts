import type { RuleRegistry } from "@voltis/modules/Validation/Registry/RuleRegistry";

/**
 * Internal accessor for the framework-singleton `RuleRegistry`.
 *
 * Mirrors the global named-rule resolver accessor: the framework
 * module sets the registry during `register()`; `v.extend(name, RuleClass)`
 * reads it so userland can register named rules without explicitly
 * resolving the registry from the container in a service provider.
 */

let globalRuleRegistry: RuleRegistry | null = null;

export function setGlobalRuleRegistry(registry: RuleRegistry): void
{
    globalRuleRegistry = registry;
}

export function getGlobalRuleRegistry(): RuleRegistry | null
{
    return globalRuleRegistry;
}
