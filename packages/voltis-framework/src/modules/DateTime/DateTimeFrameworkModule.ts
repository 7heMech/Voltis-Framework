import { config } from "#voltis/modules/Config/Helpers/config";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { Clock } from "#voltis/modules/DateTime/Clock";
import { DateTimeConfigMissingError } from "#voltis/modules/DateTime/Errors/DateTimeConfigMissingError";
import { getBoundClock } from "#voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { SystemClock } from "#voltis/modules/DateTime/SystemClock";
import { FrameworkModule } from "#voltis/modules/System/FrameworkModule";

/**
 * Config keys the DateTime module reads at runtime via the
 * `DefaultsResolver` helpers. Each is `getOrFail`-backed (no
 * framework-side default), so a missing key would otherwise throw
 * `ConfigKeyMissingError` lazily on the first downstream call —
 * typically `.toIso()` (precision) or `LocalDate.startOfWeek()`
 * (weekStart). The boot-time check below makes the failure eager
 * and replaces the generic config error with a DateTime-specific
 * one pointing at the missing `config/datetime.ts` file.
 */
const REQUIRED_DATETIME_CONFIG_KEYS: readonly string[] = [
    "datetime.iso.precision",
    "datetime.weekStart",
];

/**
 * Wires the `Clock` service into the DI container.
 *
 * Two things happen at boot:
 *
 *  1. A fresh `SystemClock` is bound on the global accessor so that
 *     subsequent `Clock.now()` calls produce sensible values right
 *     away. (The accessor would lazy-init one on first call regardless,
 *     but binding here guarantees a single instance shared with the
 *     DI container.)
 *  2. `Clock` is registered as a **transient** factory that returns
 *     the currently bound clock at *each* `container.resolve(Clock)`.
 *     A singleton factory would lock in whatever was bound at the
 *     first resolve and silently ignore later `Clock.freeze(...)`
 *     calls; transient sidesteps that footgun. The factory body is
 *     a pure global lookup, so there's no construction cost to pay
 *     per resolve.
 *
 * Note: services that **cache** the injected `Clock` reference (the
 * typical constructor-injection pattern) still hold the *resolved*
 * instance — later `Clock.freeze(...)` calls don't update what
 * they've cached. Code that needs always-current time should call
 * `Clock.now()` statically rather than injecting `Clock`. See the
 * `Clock` class JSDoc for the canonical pattern.
 */
export class DateTimeFrameworkModule extends FrameworkModule
{
    // Names this module in shutdown diagnostics (a hung hook is reported
    // by displayName), which must survive minification.
    public static readonly displayName: string = "DateTimeFrameworkModule";

    public override register(container: ServiceContainer): void
    {
        Clock.bind(new SystemClock());

        // Transient registration: `getBoundClock()` is called fresh
        // on every `container.resolve(Clock)`, so tests that
        // `Clock.freeze(...)` before resolving see the frozen
        // instance every time — not just on the first resolve.
        //
        // The `as unknown as ServiceConstructor<Clock>` cast mirrors
        // the pattern used by `LoggingFrameworkModule` for `Logger`:
        // we hand the container an already-constructed instance via
        // the factory, so the constructor signature variance never
        // matters at runtime.
        container.registerFrameworkTransientFactory(
            Clock as unknown as ServiceConstructor<Clock>,
            () => getBoundClock(),
            "Clock"
        );
    }

    /**
     * Validates that every required DateTime config key is present
     * in the global config tree at boot. Runs after userland config
     * has been merged, so a missing key indicates either an absent
     * `config/datetime.ts` file or a key the developer has removed.
     *
     * We deliberately do NOT register a framework-side fallback
     * (e.g. `IsoPrecision.Milliseconds`) for these keys — the
     * DateTime module's primitives are reached from every layer
     * of a Voltis app, and silently substituting a "reasonable"
     * default would mask a missing config file. Failing loud at
     * boot keeps the contract honest and gives the developer a
     * clear pointer at exactly which file to add.
     */
    public override boot(_container: ServiceContainer): void
    {
        for (const requiredKey of REQUIRED_DATETIME_CONFIG_KEYS)
        {
            if (!config.has(requiredKey))
            {
                throw new DateTimeConfigMissingError(requiredKey);
            }
        }
    }

    public override shutdown(_container: ServiceContainer): void
    {
        // No teardown required — nothing held to release.
    }
}
