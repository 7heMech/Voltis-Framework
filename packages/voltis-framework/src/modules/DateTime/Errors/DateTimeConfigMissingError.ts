import { DateTimeError } from "@voltis/modules/DateTime/Errors/DateTimeError";

/**
 * Thrown by {@link DateTimeFrameworkModule.boot} when a required
 * DateTime config key is absent from the global config tree at
 * boot time.
 *
 * Distinct from {@link DefaultZoneMissingError}, which fires lazily
 * the first time `resolveDefaultZone()` is called without
 * `config('app.timezone')`. This error is eager — it surfaces during
 * `bootFrameworkModules` so the developer sees a clean boot failure
 * with an actionable message, not a deferred crash on the first
 * `.toIso()` call.
 *
 * No framework-side fallback default is registered for these keys
 * deliberately: the DateTime module's primitives are reached from
 * every layer of a Voltis app, and silently picking a "reasonable"
 * default (e.g. `IsoPrecision.Milliseconds`) would mask a missing
 * `config/datetime.ts` file — the rest of the app would keep working
 * but with values the developer never chose. Failing loud at boot
 * keeps the contract honest.
 *
 * The fix in every case is the same: add (or restore) a
 * `config/datetime.ts` file in the app, populated with the
 * canonical defaults from
 * `packages/create-voltis/template/config/datetime.ts`.
 */
export class DateTimeConfigMissingError extends DateTimeError
{
    public static override readonly displayName: string = "DateTimeConfigMissingError";

    public override readonly code = "datetime-config-missing" as const;
    public readonly missingKey: string;

    public constructor(missingKey: string, options?: { cause?: unknown })
    {
        super(
            `Required DateTime config key '${missingKey}' is not set. ` +
            `The DateTime module needs a 'config/datetime.ts' file in your app, ` +
            `exporting an object with the canonical defaults. Copy the template at ` +
            `'packages/create-voltis/template/config/datetime.ts' into your app's ` +
            `'config/' directory and reboot.`,
            options
        );
        this.name = "DateTimeConfigMissingError";
        this.missingKey = missingKey;
    }
}
