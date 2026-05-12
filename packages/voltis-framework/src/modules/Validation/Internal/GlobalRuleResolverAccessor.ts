import type { NamedRuleResolver } from "@voltis/modules/Validation/FieldValidator";

/**
 * Cross-bundle global slot for the framework-singleton named-rule
 * resolver.
 *
 * Same rationale as `GlobalRuleRegistryAccessor` (and the
 * `GlobalLoggerAccessor` / `GlobalConfigAccessor` patterns this
 * mirrors): when the framework is bundled but userland code reaches
 * the validation helpers via dynamic `import()`, two physical
 * copies of this file can coexist. A module-scoped `let` would let
 * the bundled and dynamic copies drift — the framework module
 * writes one, `RequestValidation` reads the other and surfaces
 * `null` even though the resolver IS bound on the other side.
 *
 * `globalThis` plus `Symbol.for(...)` gives every duplicate a
 * shared slot, so the resolver is published once and visible
 * everywhere.
 *
 * Tests and ad-hoc validation outside the framework's DI context
 * can read `null` and the schema will simply throw if any
 * `.rule(...)` chain entry is encountered — schemas that don't use
 * named rules never touch this code path.
 *
 * `resetGlobalNamedRuleResolver()` is exported for test isolation
 * (Bun runs all tests in a single worker by default, so a fixture
 * resolver set in one test would otherwise leak into the next).
 */
const GLOBAL_RULE_RESOLVER_SLOT_KEY = Symbol.for("voltis.framework.GlobalRuleResolverAccessor.slot");

type GlobalRuleResolverSlot = {
    boundResolver: NamedRuleResolver | null;
};

function readSlot(): GlobalRuleResolverSlot
{
    const globalRecord = globalThis as Record<PropertyKey, unknown>;
    const existingSlot = globalRecord[GLOBAL_RULE_RESOLVER_SLOT_KEY] as GlobalRuleResolverSlot | undefined;

    if (existingSlot !== undefined)
    {
        return existingSlot;
    }

    const freshSlot: GlobalRuleResolverSlot = {
        boundResolver: null,
    };

    globalRecord[GLOBAL_RULE_RESOLVER_SLOT_KEY] = freshSlot;

    return freshSlot;
}

export function setGlobalNamedRuleResolver(resolver: NamedRuleResolver): void
{
    readSlot().boundResolver = resolver;
}

export function getGlobalNamedRuleResolver(): NamedRuleResolver | null
{
    return readSlot().boundResolver;
}

export function resetGlobalNamedRuleResolver(): void
{
    const globalRecord = globalThis as Record<PropertyKey, unknown>;
    delete globalRecord[GLOBAL_RULE_RESOLVER_SLOT_KEY];
}
