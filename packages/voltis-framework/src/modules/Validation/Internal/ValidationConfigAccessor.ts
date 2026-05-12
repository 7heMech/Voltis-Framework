/**
 * Cross-bundle global slot for runtime validation tuning values
 * that the `ValidationFrameworkModule` resolves from the global
 * config tree at boot time.
 *
 * Today the only value stored here is `maxArrayItems` — the
 * framework-level upper bound enforced by `ArrayField` before it
 * iterates a raw input array. It exists separately from the
 * chainable `.max(n)` rule because that rule is a per-schema
 * author-time choice, whereas this cap is a resource-safety guard
 * that runs even when an `ArrayField` has no explicit `.max(...)`
 * configured (an explicit `.max(higher)` lifts the cap on a per-
 * field basis; see `ArrayField.executeValidation` for the
 * interaction). Without the cap, an optional `v.array(...)` with
 * no size constraint would accept arrays of arbitrary length and
 * burn CPU/memory allocating one `ValidationContext` per item
 * before the HTTP layer could ever reject the request — a
 * practical DoS vector on any public endpoint.
 *
 * Mirrors the pattern used elsewhere in the framework
 * (`GlobalLoggerAccessor`, `GlobalConfigAccessor`,
 * `GlobalRuleRegistryAccessor`, `GlobalRuleResolverAccessor`):
 * `globalThis` plus a `Symbol.for(...)` key gives every physical
 * copy of this file a shared slot, so a bundled framework with
 * dynamically-imported userland still reads a single value. A
 * module-scoped `let` would let bundled and dynamic copies drift
 * — the framework module would write to one slot at boot, and an
 * `ArrayField` running from the other copy would read the
 * uninitialised default, silently regressing to the constant
 * fallback.
 *
 * Unit tests that exercise `ArrayField` directly without booting
 * the framework rely on the documented fallback constant returned
 * by `getGlobalMaxArrayItems` so they don't have to install a
 * config repository just to iterate a small array.
 *
 * `resetGlobalValidationConfig()` is exported for test isolation —
 * Bun runs every test in a single worker by default, so a fixture
 * value set in one test would otherwise leak into the next.
 */

const GLOBAL_VALIDATION_CONFIG_SLOT_KEY = Symbol.for("voltis.framework.ValidationConfigAccessor.slot");

const DEFAULT_MAX_ARRAY_ITEMS = 1000;

type GlobalValidationConfigSlot = {
    boundMaxArrayItems: number | null;
};

function readSlot(): GlobalValidationConfigSlot
{
    const globalRecord = globalThis as Record<PropertyKey, unknown>;
    const existingSlot = globalRecord[GLOBAL_VALIDATION_CONFIG_SLOT_KEY] as GlobalValidationConfigSlot | undefined;

    if (existingSlot !== undefined)
    {
        return existingSlot;
    }

    const freshSlot: GlobalValidationConfigSlot = {
        boundMaxArrayItems: null,
    };

    globalRecord[GLOBAL_VALIDATION_CONFIG_SLOT_KEY] = freshSlot;

    return freshSlot;
}

export function setGlobalMaxArrayItems(maxArrayItems: number): void
{
    readSlot().boundMaxArrayItems = maxArrayItems;
}

export function getGlobalMaxArrayItems(): number
{
    return readSlot().boundMaxArrayItems ?? DEFAULT_MAX_ARRAY_ITEMS;
}

export function resetGlobalValidationConfig(): void
{
    const globalRecord = globalThis as Record<PropertyKey, unknown>;
    delete globalRecord[GLOBAL_VALIDATION_CONFIG_SLOT_KEY];
}
