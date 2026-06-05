import { LoggerError } from "@voltis/modules/Logging/Errors/LoggerError";

/**
 * Thrown eagerly by `Application.boot` (during `applyLoggerConfig`) when
 * the `logging` config namespace is absent at boot — i.e. the app has no
 * `config/logging.ts`.
 *
 * `config/logging.ts` is a REQUIRED config file (shipped in the
 * create-voltis template), the same way every other config file is
 * required. The configured level, channels, and transports all come from
 * it, so a missing file fails the boot loudly rather than running with a
 * logger the developer never configured. The fix is mechanical: copy the
 * template's `config/logging.ts` into the app.
 *
 * Extends {@link LoggerError} so userland that already catches the
 * module's single error type catches this too. It is a library /
 * mechanism failure (a required config source is missing), which is
 * exactly what `LoggerError` represents for the Logging module.
 */
export class LoggingConfigMissingError extends LoggerError
{
    public static readonly displayName: string = "LoggingConfigMissingError";

    public readonly code = "logging-config-missing" as const;

    public constructor()
    {
        super(
            "Required 'logging' config is not set. The Logging module needs a " +
            "'config/logging.ts' file in your app exporting a 'loggingConfig' object " +
            "that defines the level, channels, and transports. Copy the template at " +
            "'packages/create-voltis/template/config/logging.ts' into your app's " +
            "'config/' directory and reboot."
        );
        this.name = "LoggingConfigMissingError";
    }
}
