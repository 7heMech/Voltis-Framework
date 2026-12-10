import type { SynchronousDispatchOutcome } from "@voltis/modules/Logging/Enums/SynchronousDispatchOutcome";
import type { FatalOptions, Logger } from "@voltis/modules/Logging/Logger";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";

/**
 * Per-channel logger handle. Captures the channel name once and forwards every
 * log call to the root {@link Logger} so all dispatch logic (queue, level
 * filter, processors, transports, bubbling) lives in one place.
 *
 * Instances are cached by `Logger.channel(name)` — reusing the same channel
 * name returns the same `ChannelLogger` instance, which keeps allocations
 * minimal on hot paths (HTTP request handling, route resolution, …).
 */
export class ChannelLogger
{
    private readonly logger: Logger;
    private readonly channelName: string;

    public constructor(logger: Logger, channelName: string)
    {
        this.logger = logger;
        this.channelName = channelName;
    }

    public get name(): string
    {
        return this.channelName;
    }

    public debug(message: string, context?: Readonly<Record<string, unknown>>): void
    {
        this.logger.dispatchFromChannel(this.channelName, LogLevel.DEBUG, message, context);
    }

    public info(message: string, context?: Readonly<Record<string, unknown>>): void
    {
        this.logger.dispatchFromChannel(this.channelName, LogLevel.INFO, message, context);
    }

    public notice(message: string, context?: Readonly<Record<string, unknown>>): void
    {
        this.logger.dispatchFromChannel(this.channelName, LogLevel.NOTICE, message, context);
    }

    public warn(message: string, context?: Readonly<Record<string, unknown>>): void
    {
        this.logger.dispatchFromChannel(this.channelName, LogLevel.WARN, message, context);
    }

    public error(message: string, context?: Readonly<Record<string, unknown>>): void
    {
        this.logger.dispatchFromChannel(this.channelName, LogLevel.ERROR, message, context);
    }

    /**
     * Whether a record of `level` logged on this channel now would be
     * handed to a transport that keeps it. See
     * {@link Logger.wouldReachTransport}.
     */
    public wouldReachTransport(level: LogLevel): boolean
    {
        return this.logger.wouldReachTransport(this.channelName, level);
    }

    /**
     * Writes a record at once, through every transport's `handleSync` path,
     * and says what happened to it. For a record that must not be lost and
     * whose writer has another place to report it when no transport wrote
     * it, as the framework's reports of uncaught failures do.
     */
    public dispatchSynchronously(
        level: LogLevel,
        message: string,
        context?: Readonly<Record<string, unknown>>
    ): SynchronousDispatchOutcome
    {
        return this.logger.dispatchFromChannelSync(this.channelName, level, message, context);
    }

    /**
     * Fatal logs bypass the async queue and write synchronously through every
     * transport's `handleSync` path. Use this when the process is about to
     * crash and pending queued records would otherwise be lost.
     *
     * Pass `{ exit: true }` to terminate the process immediately after the
     * record has been written. `exitCode` defaults to `1`.
     */
    public fatal(message: string, context?: Readonly<Record<string, unknown>>, options?: FatalOptions): void
    {
        try
        {
            this.logger.dispatchFromChannelSync(this.channelName, LogLevel.FATAL, message, context);
        }
        finally
        {
            if (options?.exit === true)
            {
                process.exit(options.exitCode ?? 1);
            }
        }
    }
}
