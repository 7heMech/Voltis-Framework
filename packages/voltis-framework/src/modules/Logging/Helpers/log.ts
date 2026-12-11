import type { Logger } from "#voltis/modules/Logging/Logger";
import { getGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";

/**
 * Global accessor for the application's root Logger.
 *
 * Symmetrical with `app()` and `config()`. The Logger is published to the
 * global slot during `Application`'s constructor (Phase 1 of the logger
 * bootstrap), so any code running after that instantiation can call
 * `log().channel('Foo').info(...)` without wiring it through the container.
 *
 * Userland classes that prefer constructor injection should instead declare a
 * `Logger` parameter — the {@link LoggingFrameworkModule} registers the same
 * singleton on the service container under the `'Logger'` type name.
 */
export function log(): Logger
{
    return getGlobalLogger();
}
