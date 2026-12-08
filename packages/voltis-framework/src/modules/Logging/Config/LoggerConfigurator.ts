import { accessSync, constants as fsConstants, mkdirSync } from "node:fs";
import { dirname, isAbsolute as isAbsolutePath, join as joinPath } from "node:path";
import type { FormatterContract } from "@voltis/modules/Logging/Contracts/FormatterContract";
import type { ProcessorContract } from "@voltis/modules/Logging/Contracts/ProcessorContract";
import type { TransportContract } from "@voltis/modules/Logging/Contracts/TransportContract";
import { LoggerError } from "@voltis/modules/Logging/Errors/LoggerError";
import { JsonFormatter } from "@voltis/modules/Logging/Formatters/JsonFormatter";
import { PrettyFormatter } from "@voltis/modules/Logging/Formatters/PrettyFormatter";
import { isFrameworkChannel } from "@voltis/modules/Logging/FrameworkChannels";
import type { Logger } from "@voltis/modules/Logging/Logger";
import { LogRecordWriter } from "@voltis/modules/Logging/LogRecordWriter";
import { LogSecretMasker } from "@voltis/modules/Logging/Masking/LogSecretMasker";
import { RequestLogExclusions } from "@voltis/modules/Logging/Middleware/RequestLogExclusions";
import { LogLevel, parseLogLevelName } from "@voltis/modules/Logging/LogLevel";
import { EnvProcessor } from "@voltis/modules/Logging/Processors/EnvProcessor";
import { IntrospectionProcessor } from "@voltis/modules/Logging/Processors/IntrospectionProcessor";
import { MemoryProcessor } from "@voltis/modules/Logging/Processors/MemoryProcessor";
import { RequestIdProcessor } from "@voltis/modules/Logging/Processors/RequestIdProcessor";
import { UserIdProcessor } from "@voltis/modules/Logging/Processors/UserIdProcessor";
import { TimestampProcessor } from "@voltis/modules/Logging/Processors/TimestampProcessor";
import { ConsoleTransport } from "@voltis/modules/Logging/Transports/ConsoleTransport";
import { FileTransport } from "@voltis/modules/Logging/Transports/FileTransport";
import { NullTransport } from "@voltis/modules/Logging/Transports/NullTransport";
import { RotatingFileTransport } from "@voltis/modules/Logging/Transports/RotatingFileTransport";
import { DailyRotationStrategy } from "@voltis/modules/Logging/Transports/Rotation/DailyRotationStrategy";
import type { RotationStrategy } from "@voltis/modules/Logging/Transports/Rotation/RotationStrategy";
import { SizeRotationStrategy } from "@voltis/modules/Logging/Transports/Rotation/SizeRotationStrategy";

import { InvalidZoneError, ZonedDateTime } from "voltis/datetime";
import type { IanaTimeZone } from "voltis/datetime";

import type {
    LoggingConfigShape,
    LoggingTransportConfig,
    RotatingFileTransportConfig,
} from "@voltis/modules/Logging/Config/LoggingConfig";

const DEFAULT_TIMESTAMP_ZONE: IanaTimeZone = "UTC" as IanaTimeZone;

/** Whether records carry the ids of the user a request acts as when `logging.processors.userId` is left out. */
const DEFAULT_USER_ID_PROCESSOR_ENABLED: boolean = true;

/** Whether a record's secrets are hidden when `logging.masking.enabled` is left out. */
const DEFAULT_MASKING_ENABLED: boolean = true;

export type LoggerConfiguratorOptions = {
    /**
     * Application base path used to resolve relative file transport paths.
     * Required so log files always land under the userland app, not the
     * framework package.
     */
    readonly applicationBasePath: string;
    /**
     * Whether to verify that the directory backing each file/rotating-file
     * transport exists and is writable when {@link LoggerConfigurator.apply}
     * runs. Defaults to `true` so the framework surfaces permission and path
     * problems as a fatal boot error instead of letting them silently corrupt
     * the async log queue at first write.
     *
     * Set to `false` ONLY in framework-internal tests that wire up a
     * configurator with synthetic paths and do not want the check to interfere.
     * Production callers must never disable this — that is what guarantees the
     * developer sees a clear error at boot if the log directory is misconfigured.
     */
    readonly verifyDirectoryAccessibility?: boolean;
};

export type LoggerReconfigurationOptions = {
    /**
     * When set, raises every console transport's minimum level to at
     * least this value — a stricter config-declared transport level
     * still wins. Console-command boots use this so the boot narrative
     * stays out of the terminal while file transports keep the full
     * log; `null` (the default) leaves the config in charge.
     */
    readonly consoleTransportMinimumLevelFloor?: LogLevel | null;
    /**
     * When `true`, every console transport is replaced with a
     * {@link NullTransport} — a detached serve child's stdout is a
     * capture file nobody tails, so structured logs flow only to the
     * file transports. Stronger than any floor (nothing is emitted at
     * any level); file and rotating-file transports are untouched.
     *
     * A config left with no surviving sink by this swap — every
     * transport a console — fails the boot with a {@link LoggerError}
     * rather than letting a detached server run unlogged.
     *
     * Set for `serve --detached` only, decided by
     * `ConsoleBootLoggingPolicy.resolveConsoleTransportSuppression`.
     */
    readonly consoleTransportSuppressed?: boolean;
};

/**
 * Reads a {@link LoggingConfigShape} and reconfigures an existing
 * {@link Logger} in place — replacing transports, processors, level
 * thresholds, and the request-id storage frame holder.
 *
 * The configurator never constructs a new Logger; it mutates the one Phase 1
 * created so the Logger reference held by the global accessor (and any
 * already-resolved injection sites) keeps working.
 */
export class LoggerConfigurator
{
    private readonly applicationBasePath: string;
    private readonly directoryAccessibilityVerificationEnabled: boolean;
    private readonly sharedRequestIdProcessor: RequestIdProcessor;

    public constructor(options: LoggerConfiguratorOptions)
    {
        this.applicationBasePath = options.applicationBasePath;
        this.directoryAccessibilityVerificationEnabled = options.verifyDirectoryAccessibility ?? true;
        this.sharedRequestIdProcessor = new RequestIdProcessor();
    }

    /**
     * The one request-id processor this configurator gives the logger,
     * whose storage instance every request-id frame is entered on.
     */
    public get requestIdProcessor(): RequestIdProcessor
    {
        return this.sharedRequestIdProcessor;
    }

    public apply(logger: Logger, configShape: LoggingConfigShape, options?: LoggerReconfigurationOptions): void
    {
        this.assertNoReservedChannelNames(configShape);
        this.assertRequestLogExclusionsAreValid(configShape);

        logger.setDefaultChannel(configShape.default);
        logger.setLevel(parseLogLevelName(configShape.level));
        logger.setFrameworkLevel(this.resolveFrameworkLevel(configShape));

        const timestampZone = this.resolveTimestampZone(configShape);
        const consoleTransportMinimumLevelFloor = options?.consoleTransportMinimumLevelFloor ?? null;
        const consoleTransportSuppressed = options?.consoleTransportSuppressed ?? false;
        const transports = configShape.transports.map((transportConfig) =>
            this.buildTransport(transportConfig, timestampZone, consoleTransportMinimumLevelFloor, consoleTransportSuppressed)
        );

        if (consoleTransportSuppressed === true)
        {
            this.assertSurvivingSinkExists(transports);
        }

        logger.setTransports(transports);

        const processors = this.buildProcessors(configShape);
        logger.setProcessors(processors);

        logger.setRecordWriter(this.buildRecordWriter(configShape));

        const channelLevels = new Map<string, LogLevel>();
        for (const channel of configShape.channels)
        {
            if (channel.level !== undefined)
            {
                channelLevels.set(channel.name, parseLogLevelName(channel.level));
            }
        }
        logger.setChannelLevels(channelLevels);

        if (configShape.queue !== undefined)
        {
            logger.setQueueMaxSize(configShape.queue.maxSize);
        }

        // Hand the shared RequestIdProcessor to the Logger only when the
        // requestId processor is enabled, and null otherwise, so that
        // log().currentRequestId() answers null when no record carries the id.
        const requestIdEnabled = configShape.processors?.requestId ?? true;
        logger.setRequestIdProcessor(requestIdEnabled ? this.sharedRequestIdProcessor : null);
    }

    /**
     * The detached-mode sink guard: suppression replaces every console
     * transport with a discard sink, so a config whose transports were
     * all consoles would leave a detached server or queue worker logging
     * nowhere — silently. A detached process with no log sink is a
     * misconfiguration, not a mode, so the boot fails loudly with the fix
     * spelled out; the all-or-nothing contracts of `server:start` and
     * `queue:start` surface this message in the operator's terminal.
     */
    private assertSurvivingSinkExists(transports: readonly TransportContract[]): void
    {
        const survivingSinkExists = transports.some(
            (transport) => transport instanceof NullTransport === false
        );

        if (survivingSinkExists === false)
        {
            throw new LoggerError(
                "Detached mode would leave this app with no log sink: a detached process's console " +
                "transports are replaced with discard sinks (its terminal is nobody's terminal), and " +
                "no other transport in config/logging.ts survives to receive records — nothing would " +
                "ever be logged anywhere. Add a file-backed transport — for example " +
                "{ driver: 'rotating-file', path: 'storage/logs/app.log', rotation: { strategy: 'daily' }, " +
                "format: 'json' } — or run it in the foreground: the server with 'bun voltis serve', a " +
                "queue worker with 'bun voltis queue:work'."
            );
        }
    }

    private assertNoReservedChannelNames(configShape: LoggingConfigShape): void
    {
        if (isFrameworkChannel(configShape.default))
        {
            throw new LoggerError(
                `'${configShape.default}' is a reserved framework channel and cannot be used as logging.default. ` +
                "Use logging.framework.level to control framework channel verbosity."
            );
        }

        for (const channel of configShape.channels)
        {
            if (isFrameworkChannel(channel.name))
            {
                throw new LoggerError(
                    `'${channel.name}' is a reserved framework channel and cannot be declared in logging.channels. ` +
                    "Use logging.framework.level to control framework channel verbosity."
                );
            }
        }
    }

    /**
     * Reads `logging.requests.exclude` as the request-logging middleware
     * will, so an entry it cannot read (one that does not start with `/`,
     * or a `*` that is not a final `/*`) fails here with a `LoggerError`,
     * when the config is applied, and not at the first request.
     */
    private assertRequestLogExclusionsAreValid(configShape: LoggingConfigShape): void
    {
        const excludedPaths = configShape.requests?.exclude;

        if (excludedPaths === undefined)
        {
            return;
        }

        if (Array.isArray(excludedPaths) === false)
        {
            throw new LoggerError(
                "logging.requests.exclude must be a list of request paths, such as ['/health', '/build/*']."
            );
        }

        new RequestLogExclusions(excludedPaths);
    }

    private resolveFrameworkLevel(configShape: LoggingConfigShape): LogLevel | null
    {
        const frameworkLevel = configShape.framework?.level;

        if (frameworkLevel === undefined)
        {
            return null;
        }

        return parseLogLevelName(frameworkLevel);
    }

    /**
     * Resolves `logging.timestampZone` and validates it as a known IANA
     * zone at boot — same defensive posture as {@link verifyLogDirectoryIsWritable}.
     *
     * An invalid zone (typo like `'Europ/London'`) would otherwise pass
     * the boot phase silently, then blow up inside the async transport
     * loop on the very first pretty-formatted record: the formatter
     * calls `Instant.atZone(zone)` → `InvalidZoneError`, which
     * `AbstractTransport.handle` catches and routes to `console.error`,
     * leaving every subsequent log record silently dropped with no
     * application-visible indication. Surfacing it here as a fatal
     * `LoggerError` makes the misconfiguration loud at the moment the
     * developer can act on it.
     */
    private resolveTimestampZone(configShape: LoggingConfigShape): IanaTimeZone
    {
        const rawZone = configShape.timestampZone ?? DEFAULT_TIMESTAMP_ZONE;

        try
        {
            ZonedDateTime.assertValidZone(rawZone);
        }
        catch (error)
        {
            if (error instanceof InvalidZoneError)
            {
                throw new LoggerError(
                    `'${rawZone}' is not a recognised IANA time zone — logging.timestampZone is invalid. ` +
                    `Zone names are case-sensitive (e.g. 'Europe/London', 'America/New_York', 'UTC'). ` +
                    `Fix the value in config/logging.ts and reboot.`
                );
            }

            throw error;
        }

        return rawZone;
    }

    private buildTransport(
        transportConfig: LoggingTransportConfig,
        timestampZone: IanaTimeZone,
        consoleTransportMinimumLevelFloor: LogLevel | null,
        consoleTransportSuppressed: boolean
    ): TransportContract
    {
        if (transportConfig.driver === "null")
        {
            return new NullTransport();
        }

        if (transportConfig.driver === "console")
        {
            if (consoleTransportSuppressed === true)
            {
                // Only a detached serve child (`serve --detached`, spawned by
                // `server:start`) suppresses the console — its stdout is a capture
                // file nobody tails. The slot becomes a discard sink rather than
                // being dropped, so file transports keep receiving every record.
                return new NullTransport();
            }

            const formatName = transportConfig.format ?? "pretty";

            // The floor only ever raises the console transport's minimum —
            // a stricter config-declared level wins over it. File and
            // rotating-file transports are deliberately untouched so the
            // full boot narrative always lands in the log files.
            const configuredMinimumLevel = transportConfig.level !== undefined
                ? parseLogLevelName(transportConfig.level)
                : null;
            const flooredMinimumLevel = consoleTransportMinimumLevelFloor === null
                ? configuredMinimumLevel
                : Math.max(configuredMinimumLevel ?? LogLevel.SILENT, consoleTransportMinimumLevelFloor) as LogLevel;

            return new ConsoleTransport({
                formatter: formatName === "pretty"
                    ? new PrettyFormatter({
                        timestampFormat: transportConfig.timestampFormat ?? "human",
                        timestampZone: timestampZone,
                    })
                    : new JsonFormatter(),
                ...(flooredMinimumLevel !== null ? { minimumLevel: flooredMinimumLevel } : {}),
                ...(transportConfig.bubble !== undefined ? { bubble: transportConfig.bubble } : {}),
            });
        }

        if (transportConfig.driver === "file")
        {
            const absolutePath = this.resolveLogFilePath(transportConfig.path);
            this.verifyLogDirectoryIsWritable(absolutePath);

            return new FileTransport({
                absolutePath: absolutePath,
                formatter: this.buildFormatter(transportConfig.format ?? "json", timestampZone),
                ...(transportConfig.level !== undefined ? { minimumLevel: parseLogLevelName(transportConfig.level) } : {}),
                ...(transportConfig.bubble !== undefined ? { bubble: transportConfig.bubble } : {}),
            });
        }

        if (transportConfig.driver === "rotating-file")
        {
            const absolutePath = this.resolveLogFilePath(transportConfig.path);
            this.verifyLogDirectoryIsWritable(absolutePath);

            return new RotatingFileTransport({
                absolutePath: absolutePath,
                formatter: this.buildFormatter(transportConfig.format ?? "json", timestampZone),
                rotationStrategy: this.buildRotationStrategy(transportConfig),
                ...(transportConfig.level !== undefined ? { minimumLevel: parseLogLevelName(transportConfig.level) } : {}),
                ...(transportConfig.bubble !== undefined ? { bubble: transportConfig.bubble } : {}),
            });
        }

        throw new LoggerError(
            `Unknown logging transport driver '${(transportConfig as { driver: string }).driver}'. ` +
            "Valid drivers are: console, file, rotating-file, null."
        );
    }

    private buildRotationStrategy(transportConfig: RotatingFileTransportConfig): RotationStrategy
    {
        const strategyName = transportConfig.rotation.strategy ?? "daily";

        if (strategyName === "daily")
        {
            return new DailyRotationStrategy({
                ...(transportConfig.rotation.maxFiles !== undefined ? { maxFiles: transportConfig.rotation.maxFiles } : {}),
            });
        }

        if (strategyName === "size")
        {
            if (transportConfig.rotation.maxBytes === undefined)
            {
                throw new LoggerError(
                    "Size-based rotation requires 'rotation.maxBytes' to be set in the logging transport config."
                );
            }

            return new SizeRotationStrategy({
                maxBytes: transportConfig.rotation.maxBytes,
                ...(transportConfig.rotation.maxFiles !== undefined ? { maxFiles: transportConfig.rotation.maxFiles } : {}),
            });
        }

        throw new LoggerError(
            `Unknown rotation strategy '${strategyName}'. Valid strategies are: daily, size.`
        );
    }

    /**
     * The writer every record passes through before it reaches a
     * transport, holding the masking rules `logging.masking` declares. A
     * setting of the wrong kind, or a field list holding an entry that
     * names no field, fails here with a `LoggerError`, when the config is
     * applied, and not at the first record.
     */
    private buildRecordWriter(configShape: LoggingConfigShape): LogRecordWriter
    {
        const maskingConfig = configShape.masking ?? {};
        const maskingEnabled = this.readMaskingSwitch(maskingConfig.enabled, "logging.masking.enabled", DEFAULT_MASKING_ENABLED);
        const masksSecretsInText = this.readMaskingSwitch(
            maskingConfig.hideSecretsInText,
            "logging.masking.hideSecretsInText",
            LogSecretMasker.DEFAULT_MASKS_SECRETS_IN_TEXT
        );

        // Built even when masking is off, so a field list that cannot be
        // read fails the boot whichever way the switch is set.
        const secretMasker = new LogSecretMasker({
            namedFields: maskingConfig.fields?.named ?? LogSecretMasker.DEFAULT_NAMED_FIELDS,
            fieldsContaining: maskingConfig.fields?.containing ?? LogSecretMasker.DEFAULT_FIELDS_CONTAINING,
            masksSecretsInText: masksSecretsInText,
        });

        return maskingEnabled ? LogRecordWriter.masking(secretMasker) : LogRecordWriter.withoutMasking();
    }

    private readMaskingSwitch(configured: unknown, settingName: string, valueWhenLeftOut: boolean): boolean
    {
        if (configured === undefined)
        {
            return valueWhenLeftOut;
        }

        if (typeof configured !== "boolean")
        {
            throw new LoggerError(`${settingName} must be true or false.`);
        }

        return configured;
    }

    private buildFormatter(formatName: "pretty" | "json", timestampZone: IanaTimeZone): FormatterContract
    {
        if (formatName === "pretty")
        {
            return new PrettyFormatter({ timestampZone: timestampZone });
        }

        return new JsonFormatter();
    }

    private buildProcessors(configShape: LoggingConfigShape): readonly ProcessorContract[]
    {
        const processorsConfig = configShape.processors ?? {};
        const processors: ProcessorContract[] = [];

        if (processorsConfig.timestamp ?? false)
        {
            processors.push(new TimestampProcessor());
        }

        if (processorsConfig.env ?? true)
        {
            processors.push(new EnvProcessor());
        }

        if (processorsConfig.memory ?? false)
        {
            processors.push(new MemoryProcessor());
        }

        if (processorsConfig.requestId ?? true)
        {
            processors.push(this.sharedRequestIdProcessor);
        }

        if (processorsConfig.userId ?? DEFAULT_USER_ID_PROCESSOR_ENABLED)
        {
            processors.push(new UserIdProcessor());
        }

        if (processorsConfig.introspection ?? false)
        {
            processors.push(new IntrospectionProcessor());
        }

        return processors;
    }

    /**
     * Ensures the directory that will hold a log file is accessible for writing
     * before the transport is handed to the Logger. Running this check eagerly at
     * boot — rather than discovering the error the first time the queue tries to
     * flush — surfaces a fatal boot error with a clear, actionable message so
     * the developer can resolve the issue immediately.
     *
     * Two failure modes are handled:
     * 1. The directory cannot be created at all (locked permissions, a regular
     *    file already occupies the path, the disk is full, the filesystem is
     *    read-only, etc.) — caught from `mkdirSync`.
     * 2. The directory exists but the process cannot write to it — caught from
     *    `accessSync(W_OK)`.
     */
    private verifyLogDirectoryIsWritable(absoluteFilePath: string): void
    {
        if (!this.directoryAccessibilityVerificationEnabled)
        {
            return;
        }

        const directory = dirname(absoluteFilePath);

        try
        {
            mkdirSync(directory, { recursive: true });
        }
        catch (error)
        {
            const nodeError = error as NodeJS.ErrnoException;
            const errorCode = nodeError.code ?? "UNKNOWN";

            throw new LoggerError(
                `Cannot create log directory '${directory}' (${errorCode}). ` +
                `Check that the parent directory exists, is a directory, and is writable by this process. ` +
                `Underlying error: ${nodeError.message}`
            );
        }

        try
        {
            accessSync(directory, fsConstants.W_OK);
        }
        catch
        {
            throw new LoggerError(
                `Log directory '${directory}' is not writable by this process. ` +
                `Fix the permissions with: chmod u+w ${directory}`
            );
        }
    }

    private resolveLogFilePath(rawPath: string): string
    {
        if (isAbsolutePath(rawPath))
        {
            return rawPath;
        }

        return joinPath(this.applicationBasePath, rawPath);
    }
}
