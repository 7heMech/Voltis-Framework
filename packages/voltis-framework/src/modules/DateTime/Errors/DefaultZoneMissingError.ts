import { DateTimeError } from "@voltis/modules/DateTime/Errors/DateTimeError";

/**
 * Thrown by `resolveDefaultZone()` when a DateTime API is called with
 * an omitted `zone?` parameter and `config('app.timezone')` is not
 * set in the userland config tree.
 *
 * In a properly-configured Voltis app this never fires — `env.schema.ts`
 * declares `APP_TIMEZONE` with a `default: 'UTC'`, and `config/app.ts`
 * exposes it as `app.timezone`. The error exists to surface the
 * misconfiguration loudly rather than silently picking a default that
 * would mask the missing key.
 */
export class DefaultZoneMissingError extends DateTimeError
{
    public static override readonly displayName: string = "DefaultZoneMissingError";

    public override readonly code = "default-zone-missing" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            `'app.timezone' is not set in the config tree. Add APP_TIMEZONE to env.schema.ts ` +
            `and expose it as 'timezone' in config/app.ts, or pass an explicit zone to the ` +
            `DateTime API you called.`,
            options
        );
        this.name = "DefaultZoneMissingError";
    }
}
