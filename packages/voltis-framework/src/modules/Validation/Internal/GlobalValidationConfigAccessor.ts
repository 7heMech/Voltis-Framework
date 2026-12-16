import { GlobalServiceSlot } from "#voltis/modules/Container/GlobalSlots/GlobalServiceSlot";

/**
 * Global slot for runtime validation tuning values that the
 * `ValidationFrameworkModule` resolves from the global config tree at
 * boot time — see {@link GlobalServiceSlot} for the cross-bundle
 * `Symbol.for` rationale every accessor shares. The slot here holds a
 * scalar config value rather than a service, and its fail-loud path is
 * deliberately unused: `getGlobalMaxArrayItems` falls back to the
 * documented constant instead of throwing.
 *
 * Two values are stored here. The first is `maxArrayItems` — the
 * framework-level upper bound enforced by `ArrayField` before it
 * iterates a raw input array. It exists separately from the chainable
 * `.max(n)` rule because that rule is a per-schema author-time choice,
 * whereas this cap is a resource-safety guard that runs even when an
 * `ArrayField` has no explicit `.max(...)` configured (an explicit
 * `.max(higher)` lifts the cap on a per-field basis; see
 * `ArrayField.executeValidation` for the interaction). Without the
 * cap, an optional `v.array(...)` with no size constraint would accept
 * arrays of arbitrary length and burn CPU/memory allocating one
 * `ValidationContext` per item before the HTTP layer could ever reject
 * the request — a practical DoS vector on any public endpoint.
 *
 * The second is `maxStringLength` — the most characters (Unicode code
 * points) a string field accepts, checked after its type check and
 * before any of its rules, so an oversized value is refused before a
 * pattern, a database rule or a hash reads it. A field's own `.max(n)`
 * or `.size(n)` above it raises it for that field, and a field built
 * with `v.string({ maxBytes })` is held to that byte limit in its
 * place (see `StringLengthCeiling`). The setting is optional:
 * `ValidationFrameworkModule` binds `DEFAULT_MAX_STRING_LENGTH` when
 * `config/validation.ts` leaves it out.
 *
 * Unit tests that exercise `ArrayField` or `StringField` directly
 * without booting the framework rely on the documented fallback
 * constants returned by the getters, so they don't have to install a
 * config repository just to validate a small value.
 *
 * `resetGlobalValidationConfig()` is exported for test isolation — Bun
 * runs every test in a single worker by default, so a fixture value
 * set in one test would otherwise leak into the next.
 */
const DEFAULT_MAX_ARRAY_ITEMS = 1000;

// Used when `config/validation.ts` leaves `maxStringLength` out, and before boot.
export const DEFAULT_MAX_STRING_LENGTH = 65_536;

const maxArrayItemsSlot = new GlobalServiceSlot<number>({
    slotKey: "voltis.framework.GlobalValidationConfigAccessor.slot",
    serviceLabel: "validation.maxArrayItems",
    bootHint: "was read before the Validation module bound it during boot.",
});

export function setGlobalMaxArrayItems(maxArrayItems: number): void
{
    maxArrayItemsSlot.bind(maxArrayItems);
}

export function getGlobalMaxArrayItems(): number
{
    return maxArrayItemsSlot.tryGet() ?? DEFAULT_MAX_ARRAY_ITEMS;
}

const maxStringLengthSlot = new GlobalServiceSlot<number>({
    slotKey: "voltis.framework.GlobalValidationConfigAccessor.maxStringLength.slot",
    serviceLabel: "validation.maxStringLength",
    bootHint: "was read before the Validation module bound it during boot.",
});

export function setGlobalMaxStringLength(maxStringLength: number): void
{
    maxStringLengthSlot.bind(maxStringLength);
}

export function getGlobalMaxStringLength(): number
{
    return maxStringLengthSlot.tryGet() ?? DEFAULT_MAX_STRING_LENGTH;
}

export function resetGlobalValidationConfig(): void
{
    maxArrayItemsSlot.reset();
    maxStringLengthSlot.reset();
}
