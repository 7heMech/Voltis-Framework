import type { ChannelLogger } from "@voltis/modules/Logging/ChannelLogger";
import type { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { FatalOptions } from "@voltis/modules/Logging/Logger";

/**
 * Logger contract — narrow public surface every Logger implementation must
 * satisfy. Used by userland code that wants to type-annotate a Logger
 * dependency without coupling to the concrete root class.
 */
export interface LoggerContract
{
    channel(channelName: string): ChannelLogger;

    debug(message: string, context?: Readonly<Record<string, unknown>>): void;
    info(message: string, context?: Readonly<Record<string, unknown>>): void;
    notice(message: string, context?: Readonly<Record<string, unknown>>): void;
    warn(message: string, context?: Readonly<Record<string, unknown>>): void;
    error(message: string, context?: Readonly<Record<string, unknown>>): void;
    fatal(message: string, context?: Readonly<Record<string, unknown>>, options?: FatalOptions): void;

    setLevel(level: LogLevel): this;

    flush(): Promise<void>;
    close(): Promise<void>;
}
