import { config } from "@voltis/modules/Config/Helpers/config";
import type { IsoPrecision } from "@voltis/modules/DateTime/Types/IsoPrecision";
import type { Weekday } from "@voltis/modules/DateTime/Types/Weekday";

/**
 * Strict readers for the DateTime module's userland-visible
 * configuration values. Each helper resolves a single key from the
 * `datetime.*` namespace owned by `config/datetime.ts`.
 *
 * "No hidden config" rule: every key is read via `config.getOrFail(...)`
 * and throws `ConfigKeyMissingError` if absent. The userland template
 * ships `config/datetime.ts` populated with the canonical defaults, so
 * a properly-scaffolded app never sees the throw. The error exists to
 * make a missing file (or missing key) obvious instead of silently
 * substituting a framework-side default.
 */

export function resolveIsoPrecision(): IsoPrecision
{
    return config.getOrFail<IsoPrecision>("datetime.iso.precision");
}

export function resolveWeekStart(): Weekday
{
    return config.getOrFail<Weekday>("datetime.weekStart");
}
