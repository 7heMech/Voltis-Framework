import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { config } from "#voltis/modules/Config/Helpers/config";
import { FrameworkModule } from "#voltis/modules/System/FrameworkModule";
import { ValidationConfigInvalidError } from "#voltis/modules/Validation/Config/ValidationConfigInvalidError";
import { ValidationConfigMissingError } from "#voltis/modules/Validation/Config/ValidationConfigMissingError";
import { setGlobalNamedRuleResolver } from "#voltis/modules/Validation/Internal/GlobalRuleResolverAccessor";
import { RuleRegistry } from "#voltis/modules/Validation/Registry/RuleRegistry";
import { RuleResolver } from "#voltis/modules/Validation/Registry/RuleResolver";
import { setGlobalRuleRegistry } from "#voltis/modules/Validation/Internal/GlobalRuleRegistryAccessor";
import {
    DEFAULT_MAX_STRING_LENGTH,
    setGlobalMaxArrayItems,
    setGlobalMaxStringLength,
} from "#voltis/modules/Validation/Internal/GlobalValidationConfigAccessor";

/**
 * Config keys the Validation module reads at boot. `maxArrayItems` is
 * the framework's array-iteration safety cap — a missing key means an
 * absent or incomplete `config/validation.ts`. Validated eagerly so the
 * cap in force is always the one the operator declared.
 */
const REQUIRED_VALIDATION_CONFIG_KEYS: readonly string[] = [
    "validation.maxArrayItems",
];

/**
 * Wires the validation module's framework-owned services into the DI
 * container and publishes the framework-singleton named-rule resolver
 * onto the global accessor that `RequestValidation` reads.
 *
 * Two services are registered:
 *  - `RuleRegistry` (singleton) — name → class map for userland rules.
 *  - `RuleResolver` (singleton) — pairs the registry with the container
 *    so `request.validate(...)` can materialise `.rule(name, params)`
 *    chain entries with full DI applied.
 *
 * The global accessor is set as a side effect so userland never has
 * to thread the resolver through controllers or service providers —
 * it's always available wherever a `RequestValidation` runs.
 */
export class ValidationFrameworkModule extends FrameworkModule
{
    // Names this module in shutdown diagnostics (a hung hook is reported
    // by displayName), which must survive minification.
    public static readonly displayName: string = "ValidationFrameworkModule";

    public override register(container: ServiceContainer): void
    {
        const registry = new RuleRegistry(container);
        const resolver = new RuleResolver(registry, container);

        container.registerFrameworkSingleton(
            RuleRegistry,
            registry,
            "RuleRegistry"
        );

        // We construct `resolver` eagerly (line above) because the
        // global accessor below needs a direct reference to it — the
        // closure captures `resolver` so `request.validate(...)` can
        // read it at zero container-roundtrip cost.
        //
        // Because we hand `registerFrameworkSingleton` an already-built
        // instance (third arg-position pattern: `Class, instance, "Name"`),
        // the container only uses `RuleResolver` as a lookup token — it
        // never calls `new RuleResolver(...)` itself. That's why the
        // strict-variance mismatch on the constructor signature doesn't
        // matter here, and the cast is safe. Same trick the Logging
        // module uses for `Logger`.
        //
        // (If we wanted lazy construction we'd use
        // `registerFrameworkSingletonFactory`, but that would force
        // the global accessor to round-trip through the container on
        // every `request.validate(...)` call — pointless overhead for
        // a singleton this cheap that we already need a direct
        // reference to.)
        container.registerFrameworkSingleton(
            RuleResolver as unknown as ServiceConstructor<RuleResolver>,
            resolver,
            "RuleResolver"
        );

        setGlobalRuleRegistry(registry);
        setGlobalNamedRuleResolver(async function(name, parameters)
        {
            return await resolver.resolve(name, parameters);
        });

        // `config/validation.ts` is a required file like every other
        // config file — fail loud if its `maxArrayItems` cap is absent
        // rather than enforcing a default the operator never declared.
        for (const requiredKey of REQUIRED_VALIDATION_CONFIG_KEYS)
        {
            if (config.has(requiredKey) === false)
            {
                throw new ValidationConfigMissingError(requiredKey);
            }
        }

        // Publish the framework-level array iteration cap and string
        // length ceiling from the config tree once at boot, so the
        // fields don't pay a config lookup per request.
        setGlobalMaxArrayItems(config.getOrFail<number>("validation.maxArrayItems"));
        setGlobalMaxStringLength(this.readMaxStringLength());
    }

    public override boot(_container: ServiceContainer): void
    {
        // No post-config work required — all wiring and the
        // `validation.maxArrayItems` lookup are handled in
        // `register()` against userland `config/validation.ts`.
        // Hook is declared per the always-declare-`boot`
        // convention so future post-config work has an obvious
        // home without a churn diff.
    }

    public override shutdown(_container: ServiceContainer): void
    {
        // No teardown required — nothing held to release.
    }

    /**
     * `validation.maxStringLength`, or `DEFAULT_MAX_STRING_LENGTH` when
     * the app's `config/validation.ts` leaves it out. A value that is
     * present must be a whole number of characters, at least 1 and
     * within the safe integer range, or the boot fails.
     */
    private readMaxStringLength(): number
    {
        const configKeyPath = "validation.maxStringLength";

        if (config.has(configKeyPath) === false)
        {
            return DEFAULT_MAX_STRING_LENGTH;
        }

        const configuredLength = config.getOrFail<unknown>(configKeyPath);

        if (typeof configuredLength !== "number" || Number.isSafeInteger(configuredLength) === false || configuredLength < 1)
        {
            throw new ValidationConfigInvalidError(
                configKeyPath,
                `it must be a whole number of characters, at least 1, and it is ${String(configuredLength)}.`
            );
        }

        return configuredLength;
    }
}
