import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { FrameworkModule } from "@voltis/modules/System/FrameworkModule";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { Logger } from "@voltis/modules/Logging/Logger";
import { RequestLoggingMiddleware } from "@voltis/modules/Logging/Middleware/RequestLoggingMiddleware";

/**
 * Registers the singleton {@link Logger} instance on the service container so
 * userland classes can constructor-inject it via a `Logger` parameter type.
 *
 * The Logger itself is constructed and configured by the
 * {@link LoggerBootstrapper} (Phase 1, in `Application`'s constructor) and
 * the {@link LoggerConfigurator} (Phase 2, after config loads). This module
 * just exposes the already-published global instance to the container — it
 * never creates a Logger itself.
 *
 * Also registers {@link RequestLoggingMiddleware} as a framework singleton so
 * userland kernels referencing it on `globalBeforeMiddleware` resolve through
 * the framework instance registry rather than falling through to the
 * compiled-class-registry lookup (which only contains userland classes and
 * would throw on framework constructors in minified production builds).
 */
export class LoggingFrameworkModule extends FrameworkModule
{
    // Names this module in shutdown diagnostics (a hung hook is reported
    // by displayName), which must survive minification.
    public static readonly displayName: string = "LoggingFrameworkModule";

    public override register(container: ServiceContainer): void
    {
        // We hand `registerFrameworkSingleton` the already-built Logger
        // instance returned by `getGlobalLogger()` — it was constructed
        // earlier by `LoggerBootstrapper` and configured by
        // `LoggerConfigurator`. With this third arg-position pattern
        // (`Class, instance, "Name"`), the container only uses `Logger`
        // as a lookup token and never calls `new Logger(...)` itself.
        // That's why the strict-variance mismatch on the constructor
        // signature doesn't matter here, and the cast is safe. Same
        // trick `Kernel` uses for `Application`.
        container.registerFrameworkSingleton(
            Logger as unknown as ServiceConstructor<Logger>,
            getGlobalLogger(),
            "Logger"
        );

        container.registerFrameworkSingleton(
            RequestLoggingMiddleware,
            new RequestLoggingMiddleware(),
            "RequestLoggingMiddleware"
        );
    }

    public override boot(_container: ServiceContainer): void
    {
        // No post-config work required — the Logger is already
        // fully configured by `LoggerConfigurator` before any
        // framework module runs. Hook is declared per the
        // always-declare-`boot` convention so future post-config
        // work has an obvious home without a churn diff.
    }

    public override shutdown(_container: ServiceContainer): void
    {
        // Deliberately empty — the logger is closed TERMINALLY by the
        // ShutdownCoordinator, after every module hook, so all teardown
        // work can still log. Closing it here would silence the tail of
        // the shutdown narrative; never "fix" this into logger.close().
    }
}
