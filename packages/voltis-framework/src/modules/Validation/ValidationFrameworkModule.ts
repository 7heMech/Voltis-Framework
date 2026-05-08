import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { FrameworkModule } from "@voltis/modules/System/FrameworkModule";
import { RuleRegistry } from "@voltis/modules/Validation/Registry/RuleRegistry";

/**
 * Registers the validation module's framework-owned services on the DI
 * container.
 *
 * Phase 1 only registers the {@link RuleRegistry} singleton so userland
 * service providers can resolve and contribute named rules. The full
 * `v.string().rule(name, params)` chain method that consumes the registry
 * lands in Phase 2 — placement here means the wiring already exists when
 * that work begins.
 */
export class ValidationFrameworkModule extends FrameworkModule
{
    public override register(container: ServiceContainer): void
    {
        container.registerFrameworkSingleton(
            RuleRegistry,
            new RuleRegistry(),
            "RuleRegistry"
        );
    }
}
