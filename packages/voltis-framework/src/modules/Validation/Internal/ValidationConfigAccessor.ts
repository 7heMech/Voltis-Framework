/**
 * Internal accessor for runtime validation tuning values that the
 * `ValidationFrameworkModule` resolves from the global config tree at
 * boot time.
 *
 * Today the only value stored here is `maxArrayItems` — the
 * framework-level upper bound enforced by `ArrayField` before it
 * iterates a raw input array. It exists separately from the chainable
 * `.max(n)` rule because that rule is a per-schema author-time choice,
 * whereas this cap is an unconditional resource-safety guard that runs
 * even when an `ArrayField` has no explicit `.max(...)` configured.
 * Without it, an optional `v.array(...)` with no size constraint would
 * accept arrays of arbitrary length and burn CPU/memory allocating one
 * `ValidationContext` per item before the HTTP layer could ever
 * reject the request — a practical DoS vector on any public endpoint.
 *
 * Mirrors the `GlobalRuleResolverAccessor` pattern used elsewhere in
 * the Validation module: the framework module sets the value during
 * `register()` (after `ConfigBootstrapper` has populated the config
 * tree), and field validators read it whenever they need it at
 * validation time.
 *
 * Unit tests that exercise `ArrayField` directly without booting the
 * framework rely on the documented fallback constant returned by the
 * getter so they don't have to install a config repository just to
 * iterate a small array.
 */

const DEFAULT_MAX_ARRAY_ITEMS = 1000;

let globalMaxArrayItems: number | null = null;

export function setGlobalMaxArrayItems(maxArrayItems: number): void
{
    globalMaxArrayItems = maxArrayItems;
}

export function getGlobalMaxArrayItems(): number
{
    return globalMaxArrayItems ?? DEFAULT_MAX_ARRAY_ITEMS;
}

export function resetGlobalValidationConfig(): void
{
    globalMaxArrayItems = null;
}
