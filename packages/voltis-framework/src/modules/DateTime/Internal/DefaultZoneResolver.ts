import { config } from "@voltis/modules/Config/Helpers/config";
import { DefaultZoneMissingError } from "@voltis/modules/DateTime/Errors/DefaultZoneMissingError";
import type { IanaTimeZone } from "@voltis/modules/DateTime/Types/IanaTimeZone";

/**
 * Resolves the default IANA time zone for any DateTime API call that
 * omits an explicit `zone?` parameter.
 *
 * Reads `config('app.timezone')` — the canonical home of the
 * application-wide default zone, declared by userland in
 * `config/app.ts` and backed by the `APP_TIMEZONE` env var
 * (default: `'UTC'`).
 *
 * Throws {@link DefaultZoneMissingError} if the key is unset. In a
 * properly-configured app this never fires because `env.schema.ts`
 * supplies the `'UTC'` fallback — the error exists to surface the
 * misconfiguration loudly rather than silently picking a default.
 */
export function resolveDefaultZone(): IanaTimeZone
{
    const zone = config<string>("app.timezone");

    if (zone === undefined)
    {
        throw new DefaultZoneMissingError();
    }

    return zone as IanaTimeZone;
}
