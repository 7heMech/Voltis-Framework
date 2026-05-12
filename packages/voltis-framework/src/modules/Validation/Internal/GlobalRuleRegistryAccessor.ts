import type { RuleRegistry } from "@voltis/modules/Validation/Registry/RuleRegistry";

/**
 * Cross-bundle global slot for the `RuleRegistry` singleton owned by
 * the Validation module.
 *
 * Mirrors the rationale documented on `GlobalLoggerAccessor` and
 * `GlobalConfigAccessor`: when the framework is bundled but userland
 * files (service providers, dynamically-loaded plugins, etc.) reach
 * the validation helpers via dynamic `import()`, two physical copies
 * of `@voltis/modules/Validation/Internal/*` can coexist — each with
 * its own module-scoped variables. A plain `let globalRuleRegistry`
 * therefore diverges across copies, so the framework module's
 * `setGlobalRuleRegistry(...)` writes the bundled copy's variable
 * and `v.extend(...)` running from a dynamically-loaded module reads
 * the dynamic copy's `null` — causing `v.extend()` to throw "the
 * framework has not booted" even though it has.
 *
 * Storing the bound instance on `globalThis` under a stable
 * `Symbol.for(...)` key keeps every duplicate pointed at the same
 * underlying slot. `Symbol.for` is registry-keyed by the JS engine,
 * so the symbol resolves identically across every copy of this file.
 *
 * `resetGlobalRuleRegistry()` is exported for test isolation — Bun
 * runs every test in a single worker by default, so a test that
 * sets a fixture registry must clear it in teardown or it leaks
 * into every subsequent file in the same worker.
 */
const GLOBAL_RULE_REGISTRY_SLOT_KEY = Symbol.for("voltis.framework.GlobalRuleRegistryAccessor.slot");

type GlobalRuleRegistrySlot = {
    boundRegistry: RuleRegistry | null;
};

function readSlot(): GlobalRuleRegistrySlot
{
    const globalRecord = globalThis as Record<PropertyKey, unknown>;
    const existingSlot = globalRecord[GLOBAL_RULE_REGISTRY_SLOT_KEY] as GlobalRuleRegistrySlot | undefined;

    if (existingSlot !== undefined)
    {
        return existingSlot;
    }

    const freshSlot: GlobalRuleRegistrySlot = {
        boundRegistry: null,
    };

    globalRecord[GLOBAL_RULE_REGISTRY_SLOT_KEY] = freshSlot;

    return freshSlot;
}

export function setGlobalRuleRegistry(registry: RuleRegistry): void
{
    readSlot().boundRegistry = registry;
}

export function getGlobalRuleRegistry(): RuleRegistry | null
{
    return readSlot().boundRegistry;
}

export function resetGlobalRuleRegistry(): void
{
    const globalRecord = globalThis as Record<PropertyKey, unknown>;
    delete globalRecord[GLOBAL_RULE_REGISTRY_SLOT_KEY];
}
