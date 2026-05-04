import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { FrameworkModule } from "@voltis/modules/System/FrameworkModule";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { Logger } from "@voltis/modules/Logging/Logger";

/**
 * Registers the singleton {@link Logger} instance on the service container so
 * userland classes can constructor-inject it via a `Logger` parameter type.
 *
 * The Logger itself is constructed and configured by the
 * {@link LoggerBootstrapper} (Phase 1, in `Application`'s constructor) and
 * the {@link LoggerConfigurator} (Phase 2, after config loads). This module
 * just exposes the already-published global instance to the container — it
 * never creates a Logger itself.
 */
export class LoggingFrameworkModule extends FrameworkModule
{
    public override register(container: ServiceContainer): void
    {
        // `Logger`'s constructor takes a specific `LoggerOptions` argument and so
        // does not satisfy `ServiceConstructor`'s permissive `(...args: unknown[])`
        // signature under strict variance. The cast is safe: the container only
        // ever needs the class as a token identity and never instantiates
        // framework-registered singletons itself. Same pattern as Kernel uses
        // for `Application`.
        container.registerFrameworkSingleton(
            Logger as unknown as ServiceConstructor<Logger>,
            getGlobalLogger(),
            "Logger"
        );
    }
}
