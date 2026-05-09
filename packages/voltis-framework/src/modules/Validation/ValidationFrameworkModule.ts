import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { FrameworkModule } from "@voltis/modules/System/FrameworkModule";
import { setGlobalNamedRuleResolver } from "@voltis/modules/Validation/Internal/GlobalRuleResolverAccessor";
import { RuleRegistry } from "@voltis/modules/Validation/Registry/RuleRegistry";
import { RuleResolver } from "@voltis/modules/Validation/Registry/RuleResolver";
import { setGlobalRuleRegistry } from "@voltis/modules/Validation/Internal/GlobalRuleRegistryAccessor";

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
    public override register(container: ServiceContainer): void
    {
        const registry = new RuleRegistry();
        const resolver = new RuleResolver(registry, container);

        container.registerFrameworkSingleton(
            RuleRegistry,
            registry,
            "RuleRegistry"
        );
    }
}
