// Core
export { Logger } from "#voltis/modules/Logging/Logger";
export type { FatalOptions } from "#voltis/modules/Logging/Logger";
export { ChannelLogger } from "#voltis/modules/Logging/ChannelLogger";
export { LogLevel, logLevelName } from "#voltis/modules/Logging/LogLevel";
export type { LogLevelName, LogLevelInput } from "#voltis/modules/Logging/LogLevel";
export type { LogRecord, WrittenLogRecord } from "#voltis/modules/Logging/LogRecord";
export { LoggerError } from "#voltis/modules/Logging/Errors/LoggerError";

// Security — escapes the characters that would let a logged string forge a log
// line, drive a terminal or reorder a displayed line. The built-in formatters
// apply it to every field they write; exported for custom formatters, and for
// custom transports that implement `TransportContract` directly.
export { LogMessageSanitiser } from "#voltis/modules/Logging/LogMessageSanitiser";

// Errors — limit which of an error's own properties a log writes, for one
// whose properties can hold what must never be logged.
export { ErrorLogDetails } from "#voltis/modules/Logging/ErrorLogDetails";

// Helpers
export { log } from "#voltis/modules/Logging/Helpers/log";

// Contracts — implement these to write a custom transport, formatter, or processor
export type { LoggerContract } from "#voltis/modules/Logging/Contracts/LoggerContract";
export type { TransportContract } from "#voltis/modules/Logging/Contracts/TransportContract";
// What a transport's `writeImmediately()` answers.
export { ImmediateWriteOutcome } from "#voltis/modules/Logging/Enums/ImmediateWriteOutcome";
export type { FormatterContract } from "#voltis/modules/Logging/Contracts/FormatterContract";
export type { ProcessorContract } from "#voltis/modules/Logging/Contracts/ProcessorContract";

// Transports — built-in drivers; extend AbstractTransport to write your own
export { AbstractTransport } from "#voltis/modules/Logging/Transports/AbstractTransport";
export type { AbstractTransportOptions } from "#voltis/modules/Logging/Transports/AbstractTransport";
export { ConsoleTransport } from "#voltis/modules/Logging/Transports/ConsoleTransport";
export { FileTransport } from "#voltis/modules/Logging/Transports/FileTransport";
export type { FileTransportOptions } from "#voltis/modules/Logging/Transports/FileTransport";
export { RotatingFileTransport } from "#voltis/modules/Logging/Transports/RotatingFileTransport";
export type { RotatingFileTransportOptions } from "#voltis/modules/Logging/Transports/RotatingFileTransport";
export { NullTransport } from "#voltis/modules/Logging/Transports/NullTransport";

// Rotation strategies — implement RotationStrategy to write a custom one
export type {
    RotationStrategy,
    RotationContext,
    RotationDecision,
} from "#voltis/modules/Logging/Transports/Rotation/RotationStrategy";
export { DailyRotationStrategy } from "#voltis/modules/Logging/Transports/Rotation/DailyRotationStrategy";
export type { DailyRotationStrategyOptions } from "#voltis/modules/Logging/Transports/Rotation/DailyRotationStrategy";
export { SizeRotationStrategy } from "#voltis/modules/Logging/Transports/Rotation/SizeRotationStrategy";
export type { SizeRotationStrategyOptions } from "#voltis/modules/Logging/Transports/Rotation/SizeRotationStrategy";

// Formatters — implement FormatterContract to write a custom one
export { PrettyFormatter } from "#voltis/modules/Logging/Formatters/PrettyFormatter";
export type { PrettyFormatterOptions } from "#voltis/modules/Logging/Formatters/PrettyFormatter";
export { JsonFormatter } from "#voltis/modules/Logging/Formatters/JsonFormatter";
export { ExceptionFormatter } from "#voltis/modules/Logging/Formatters/ExceptionFormatter";
// Writes any value the way the built-in formatters do, for a custom formatter.
export { LogValueNormaliser } from "#voltis/modules/Logging/Formatters/LogValueNormaliser";
export type {
    NormalisedLogRecord,
    NormalisedLogValue,
    SerialisedException,
} from "#voltis/modules/Logging/Formatters/LogValueNormaliser";

// Processors — implement ProcessorContract to write a custom one
export { TimestampProcessor } from "#voltis/modules/Logging/Processors/TimestampProcessor";
export { EnvProcessor } from "#voltis/modules/Logging/Processors/EnvProcessor";
export { MemoryProcessor } from "#voltis/modules/Logging/Processors/MemoryProcessor";
export { RequestIdProcessor } from "#voltis/modules/Logging/Processors/RequestIdProcessor";
export { UserIdProcessor } from "#voltis/modules/Logging/Processors/UserIdProcessor";
export { IntrospectionProcessor } from "#voltis/modules/Logging/Processors/IntrospectionProcessor";

// Middleware
export { RequestLoggingMiddleware } from "#voltis/modules/Logging/Middleware/RequestLoggingMiddleware";

// Config types — used in config/logging.ts for type annotations
export type {
    LoggingConfigShape,
    LoggingTransportConfig,
    LoggingChannelConfig,
    LoggingFrameworkConfig,
    LoggingProcessorsConfig,
    LoggingQueueConfig,
    LoggingRequestsConfig,
    LoggingMaskingConfig,
    LoggingMaskingFieldsConfig,
    LoggingFormatName,
    ConsoleTransportConfig,
    FileTransportConfig,
    RotatingFileTransportConfig,
    NullTransportConfig,
} from "#voltis/modules/Logging/Config/LoggingConfig";
