import { setGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { Logger } from "@voltis/modules/Logging/Logger";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { ConsoleTransport } from "@voltis/modules/Logging/Transports/ConsoleTransport";
import { PrettyFormatter } from "@voltis/modules/Logging/Formatters/PrettyFormatter";

/**
 * Two-phase bootstrap for the Logging module.
 *
 * Phase 1 (`bootDefault`): runs inside the {@link Application} constructor.
 * Returns a Logger preconfigured with console-only output and INFO level so
 * any framework code that runs *before* `ConfigBootstrapper` finishes (early
 * Application init, configuration loading itself) can still produce log
 * output. The Logger is also published to the global slot so `log()` works
 * immediately.
 *
 * Phase 2 (`LoggerConfigurator.apply`): runs after `ConfigBootstrapper` has
 * loaded `config('logging.*')` and reconfigures the *same* Logger instance in
 * place. Mutation rather than replacement is deliberate so any reference held
 * by already-resolved code paths keeps working.
 */
export class LoggerBootstrapper
{
    public bootDefault(): Logger
    {
        const defaultLogger = new Logger({
            minimumLevel: LogLevel.INFO,
            defaultChannel: "Voltis",
            transports: [
                new ConsoleTransport({
                    formatter: new PrettyFormatter(),
                }),
            ],
            processors: [],
            queueMaxSize: 10_000,
        });

        setGlobalLogger(defaultLogger);

        return defaultLogger;
    }
}
