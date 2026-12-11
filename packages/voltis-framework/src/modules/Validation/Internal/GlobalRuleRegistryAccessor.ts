import { GlobalServiceSlot } from "#voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import type { RuleRegistry } from "#voltis/modules/Validation/Registry/RuleRegistry";

/**
 * Global slot for the `RuleRegistry` singleton owned by the Validation
 * module — see {@link GlobalServiceSlot} for the cross-bundle
 * `Symbol.for` rationale every accessor shares.
 *
 * The getter is nullable by design: `v.extend(...)` owns the "not
 * booted yet" decision itself (it raises its own targeted error), so
 * this wrapper reads through `tryGet()` and the slot's fail-loud path
 * is deliberately unused.
 *
 * `resetGlobalRuleRegistry()` is exported for test isolation — Bun
 * runs every test in a single worker by default, so a test that sets
 * a fixture registry must clear it in teardown or it leaks into every
 * subsequent file in the same worker.
 */
const ruleRegistrySlot = new GlobalServiceSlot<RuleRegistry>({
    slotKey: "voltis.framework.GlobalRuleRegistryAccessor.slot",
    serviceLabel: "v.extend() / RuleRegistry",
    bootHint: "was used before the Validation module bound the rule registry during boot.",
});

export function setGlobalRuleRegistry(registry: RuleRegistry): void
{
    ruleRegistrySlot.bind(registry);
}

export function getGlobalRuleRegistry(): RuleRegistry | null
{
    return ruleRegistrySlot.tryGet();
}

export function resetGlobalRuleRegistry(): void
{
    ruleRegistrySlot.reset();
}
