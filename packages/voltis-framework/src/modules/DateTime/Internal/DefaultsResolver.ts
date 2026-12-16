import { config } from "#voltis/modules/Config/Helpers/config";
import type { IsoPrecision } from "#voltis/modules/DateTime/Types/IsoPrecision";
import type { Weekday } from "#voltis/modules/DateTime/Types/Weekday";

/**
 * Strict readers for the DateTime module's userland-visible
 * configuration values. Each helper resolves a single key from
 * either the `datetime.*` namespace (owned by `config/datetime.ts`)
 * or the `app.*` namespace (owned by `config/app.ts`).
 *
 * "No hidden config" rule: every key is read via `config.getOrFail(...)`
 * and throws `ConfigKeyMissingError` if absent. The userland template
 * ships both config files populated with canonical defaults, so a
 * properly-scaffolded app never sees the throw. The error exists to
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

/**
 * Resolves the default locale used by `.format(token)` and any
 * parsing path that touches locale-aware tokens (`EEEE`, `MMMM`,
 * `a`). Without this, Luxon falls back to the runtime's *system*
 * locale, which is non-deterministic across deployment environments
 * (dev vs CI vs prod) — a real "works on my machine" footgun.
 *
 * Sourced from `config('app.locale')`, declared in env.schema.ts and
 * shipped with the template at `'en-GB'`. v1 has no i18n support;
 * the locale only affects the rendered month / weekday names and the
 * AM-PM marker. When i18n lands, this resolver stays as the default
 * source — userland still overrides per-call with `{ locale }`.
 */
export function resolveDefaultLocale(): string
{
    return config.getOrFail<string>("app.locale");
}
