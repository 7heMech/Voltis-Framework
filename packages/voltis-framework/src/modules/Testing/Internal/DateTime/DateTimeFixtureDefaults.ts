import { IsoPrecision, Weekday } from "voltis/datetime";

/**
 * Canonical `datetime.*` config payload for framework test fixtures.
 *
 * `DateTimeFrameworkModule.boot()` requires `datetime.iso.precision`
 * and `datetime.weekStart` to be present in the global config tree —
 * any fixture that drives `Application.boot()` end-to-end must
 * therefore ship a `config/datetime.ts` file. Most fixtures do not
 * exercise datetime behaviour at all; they just need the keys
 * present so the boot check passes.
 *
 * Re-export this from each fixture's `config/datetime.ts`:
 *
 * ```ts
 * export { datetimeConfig } from "@voltis/modules/Testing/Internal/DateTime/DateTimeFixtureDefaults";
 * ```
 *
 * Mirrors the canonical defaults shipped to userland by
 * `packages/create-voltis/template/config/datetime.ts`. Fixtures
 * that genuinely need to vary datetime config (rare) should write
 * their own `config/datetime.ts` instead of importing this one.
 */
export const datetimeConfig = {
    iso: {
        precision: IsoPrecision.Milliseconds,
    },
    weekStart: Weekday.Monday,
} as const;
