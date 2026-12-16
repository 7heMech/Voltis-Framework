import type { ChannelLogger } from "#voltis/modules/Logging/ChannelLogger";
import type { FatalOptions } from "#voltis/modules/Logging/Logger";

/**
 * Logger contract — narrow public surface every Logger implementation must
 * satisfy. Used by userland code that wants to type-annotate a Logger
 * dependency without coupling to the concrete root class.
 *
 * Deliberately omits mutation methods (`setLevel`, `setTransports`,
 * `setProcessors`, etc.) — callers that hold a `LoggerContract` reference
 * only need to emit records, not reconfigure the logger. Code that must
 * reconfigure (e.g. `LoggerConfigurator`) holds the concrete `Logger` directly.
 */
export interface LoggerContract
{
    channel(channelName: string): ChannelLogger;

    runWithRequestId<CallbackReturn>(requestId: string | null, callback: () => CallbackReturn): CallbackReturn;

    /** The request id the ambient `runWithRequestId` scope carries — `null` outside one, or when the processor is off. */
    currentRequestId(): string | null;

    debug(message: string, context?: Readonly<Record<string, unknown>>): void;
    info(message: string, context?: Readonly<Record<string, unknown>>): void;
    notice(message: string, context?: Readonly<Record<string, unknown>>): void;
    warn(message: string, context?: Readonly<Record<string, unknown>>): void;
    error(message: string, context?: Readonly<Record<string, unknown>>): void;
    fatal(message: string, context?: Readonly<Record<string, unknown>>, options?: FatalOptions): void;

    flush(): Promise<void>;
    close(): Promise<void>;
}
