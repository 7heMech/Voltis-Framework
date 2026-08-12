import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import type { NamedRuleResolver } from "@voltis/modules/Validation/FieldValidator";

/**
 * Global slot for the framework-singleton named-rule resolver — see
 * {@link GlobalServiceSlot} for the cross-bundle `Symbol.for`
 * rationale every accessor shares.
 *
 * The getter is nullable by design: tests and ad-hoc validation
 * outside the framework's DI context legitimately read `null`, and a
 * schema only throws if a `.rule(...)` chain entry is actually hit —
 * schemas that don't use named rules never touch this code path. This
 * wrapper therefore reads through `tryGet()` and the slot's fail-loud
 * path is deliberately unused.
 *
 * `resetGlobalNamedRuleResolver()` is exported for test isolation
 * (Bun runs all tests in a single worker by default, so a fixture
 * resolver set in one test would otherwise leak into the next).
 */
const namedRuleResolverSlot = new GlobalServiceSlot<NamedRuleResolver>({
    slotKey: "voltis.framework.GlobalRuleResolverAccessor.slot",
    serviceLabel: "RequestValidation / NamedRuleResolver",
    bootHint: "was used before the Validation module bound the named-rule resolver during boot.",
});

export function setGlobalNamedRuleResolver(resolver: NamedRuleResolver): void
{
    namedRuleResolverSlot.bind(resolver);
}

export function getGlobalNamedRuleResolver(): NamedRuleResolver | null
{
    return namedRuleResolverSlot.tryGet();
}

export function resetGlobalNamedRuleResolver(): void
{
    namedRuleResolverSlot.reset();
}
