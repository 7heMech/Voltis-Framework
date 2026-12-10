import { Clock } from "voltis/datetime";

import { ChannelLogger } from "@voltis/modules/Logging/ChannelLogger";
import type { LoggerContract } from "@voltis/modules/Logging/Contracts/LoggerContract";
import type { ProcessorContract } from "@voltis/modules/Logging/Contracts/ProcessorContract";
import type { TransportContract } from "@voltis/modules/Logging/Contracts/TransportContract";
import { ImmediateWriteOutcome } from "@voltis/modules/Logging/Enums/ImmediateWriteOutcome";
import { QueuedRecordDelivery } from "@voltis/modules/Logging/Enums/QueuedRecordDelivery";
import { SynchronousDispatchOutcome } from "@voltis/modules/Logging/Enums/SynchronousDispatchOutcome";
import { UnwrittenRecordFallback } from "@voltis/modules/Logging/Enums/UnwrittenRecordFallback";
import { isFrameworkChannel } from "@voltis/modules/Logging/FrameworkChannels";
import { RequestLogFrame } from "@voltis/modules/Logging/Internal/RequestLogFrame";
import { LastResortErrorWriter } from "@voltis/modules/Logging/LastResortErrorWriter";
import { LogValueNormaliser } from "@voltis/modules/Logging/Formatters/LogValueNormaliser";
import { LogContextCapture } from "@voltis/modules/Logging/LogContextCapture";
import { LogLevel, logLevelName } from "@voltis/modules/Logging/LogLevel";
import { LogQueue } from "@voltis/modules/Logging/LogQueue";
import type { LogRecord, WrittenLogRecord } from "@voltis/modules/Logging/LogRecord";
import { LogRecordWriter } from "@voltis/modules/Logging/LogRecordWriter";
import { LogSecretMasker } from "@voltis/modules/Logging/Masking/LogSecretMasker";
import type { RequestIdProcessor } from "@voltis/modules/Logging/Processors/RequestIdProcessor";
import { FileTransport } from "@voltis/modules/Logging/Transports/FileTransport";
import { NullTransport } from "@voltis/modules/Logging/Transports/NullTransport";
import { RotatingFileTransport } from "@voltis/modules/Logging/Transports/RotatingFileTransport";
import type { QueuedLogRecord } from "@voltis/modules/Logging/Types/QueuedLogRecord";

export type LoggerOptions = {
    readonly minimumLevel: LogLevel;
    readonly defaultChannel: string;
    readonly transports: readonly TransportContract[];
    readonly processors: readonly ProcessorContract[];
    readonly queueMaxSize: number;
};

/**
 * Options accepted by {@link Logger.fatal} and {@link ChannelLogger.fatal}.
 *
 * `exit` — when `true`, the process is terminated via `process.exit(exitCode)`
 * as soon as every transport has been asked to write the fatal record
 * immediately. A transport that wrote it then has it; one that answered
 * `NotWritten` never receives it, since the process ends before the queue
 * can hand it on. When no transport wrote it, the record is on stderr
 * before the process ends.
 *
 * `exitCode` — the exit code passed to `process.exit()`. Defaults to `1`.
 * Pass `0` only when the fatal event is considered a clean termination (rare).
 */
export type FatalOptions = {
    readonly exit?: boolean;
    readonly exitCode?: number;
};

/**
 * Root logger. Owns transports, processors, the level threshold, the async
 * queue, and the per-channel logger cache.
 *
 * Phase 1 of the bootstrap creates a Logger with sensible defaults so framework
 * startup messages (which run before config loads) can use it immediately.
 * Phase 2 calls `setTransports`, `setProcessors`, `setRecordWriter`, `setLevel`,
 * `setDefaultChannel`, and `setFrameworkLevel` to reconfigure the same instance
 * from `config('logging.*')`. Mutation is preferred over replacement so any class
 * that has already grabbed a Logger reference keeps working.
 */
export class Logger implements LoggerContract
{
    private static readonly DEFAULT_QUEUE_MAX_SIZE = 10_000;

    private minimumLevel: LogLevel;
    private frameworkLevel: LogLevel | null;
    private channelLevels: Map<string, LogLevel>;
    private defaultChannelName: string;
    private transports: readonly TransportContract[];
    private processors: readonly ProcessorContract[];
    private requestIdProcessor: RequestIdProcessor | null;
    private readonly channelCache: Map<string, ChannelLogger>;
    private recordWriter: LogRecordWriter;
    private logQueue: LogQueue<QueuedLogRecord>;

    public constructor(options: LoggerOptions)
    {
        this.minimumLevel = options.minimumLevel;
        this.frameworkLevel = null;
        this.channelLevels = new Map();
        this.defaultChannelName = options.defaultChannel;
        this.transports = options.transports;
        this.processors = options.processors;
        this.requestIdProcessor = null;
        this.channelCache = new Map<string, ChannelLogger>();
        // Until the logging config is applied, a record's secrets are
        // hidden by the rules a new app starts with, so a record logged
        // while the app boots is masked too.
        this.recordWriter = LogRecordWriter.masking(LogSecretMasker.withDefaultRules());
        this.logQueue = this.createQueue(options.queueMaxSize);
    }

    /**
     * Absolute paths of every file-backed transport currently configured
     * — what "your logs are here" surfaces (`server:status`, the
     * detached-start checklist) print. Console and null transports have
     * no path and are skipped.
     */
    public describeFileTransportPaths(): readonly string[]
    {
        const fileTransportPaths: string[] = [];

        for (const transport of this.transports)
        {
            if (transport instanceof FileTransport || transport instanceof RotatingFileTransport)
            {
                fileTransportPaths.push(transport.path);
            }
        }

        return fileTransportPaths;
    }

    public channel(channelName: string): ChannelLogger
    {
        const cachedChannel = this.channelCache.get(channelName);

        if (cachedChannel !== undefined)
        {
            return cachedChannel;
        }

        const newChannel = new ChannelLogger(this, channelName);
        this.channelCache.set(channelName, newChannel);

        return newChannel;
    }

    public debug(message: string, context?: Readonly<Record<string, unknown>>): void
    {
        this.dispatchFromChannel(this.defaultChannelName, LogLevel.DEBUG, message, context);
    }

    public info(message: string, context?: Readonly<Record<string, unknown>>): void
    {
        this.dispatchFromChannel(this.defaultChannelName, LogLevel.INFO, message, context);
    }

    public notice(message: string, context?: Readonly<Record<string, unknown>>): void
    {
        this.dispatchFromChannel(this.defaultChannelName, LogLevel.NOTICE, message, context);
    }

    public warn(message: string, context?: Readonly<Record<string, unknown>>): void
    {
        this.dispatchFromChannel(this.defaultChannelName, LogLevel.WARN, message, context);
    }

    public error(message: string, context?: Readonly<Record<string, unknown>>): void
    {
        this.dispatchFromChannel(this.defaultChannelName, LogLevel.ERROR, message, context);
    }

    public fatal(message: string, context?: Readonly<Record<string, unknown>>, options?: FatalOptions): void
    {
        this.fatalFromChannel(this.defaultChannelName, message, context, options);
    }

    /**
     * Writes a fatal record on `channelName` immediately: what `fatal()`
     * does on the logger and on a channel alike.
     *
     * When no transport answered that it wrote the record, the logger
     * writes it to stderr before this method returns or exits. Every
     * transport may have failed, or the only ones left take the record
     * later from the queue, which a process that is about to end may never
     * drain. A record the level gate dropped is written nowhere, since the
     * application's own setting dropped it.
     *
     * With `exit: true` the process ends as soon as that is done, whatever
     * happened to the record.
     */
    public fatalFromChannel(
        channelName: string,
        message: string,
        context: Readonly<Record<string, unknown>> | undefined,
        options: FatalOptions | undefined
    ): void
    {
        try
        {
            this.dispatchImmediately(channelName, LogLevel.FATAL, message, context, UnwrittenRecordFallback.WriteToStderr);
        }
        finally
        {
            if (options?.exit === true)
            {
                process.exit(options.exitCode ?? 1);
            }
        }
    }

    public setLevel(level: LogLevel): this
    {
        this.minimumLevel = level;
        return this;
    }

    public setFrameworkLevel(level: LogLevel | null): this
    {
        this.frameworkLevel = level;
        return this;
    }

    /**
     * Replace the entire per-channel level override map.
     *
     * Channels listed here use their own minimum level instead of the global
     * `minimumLevel`. Passing an empty map clears all overrides. Called by
     * {@link LoggerConfigurator.apply} on every reconfiguration so that removing
     * a channel override from `config/logging.ts` takes effect immediately.
     *
     * Framework channels (`HTTP`, `Router`, etc.) are forbidden from appearing
     * in the channels config, so their level is always controlled by
     * `frameworkLevel`, never by this map.
     */
    public setChannelLevels(levels: ReadonlyMap<string, LogLevel>): this
    {
        this.channelLevels = new Map(levels);
        return this;
    }

    public setRequestIdProcessor(processor: RequestIdProcessor | null): this
    {
        this.requestIdProcessor = processor;
        return this;
    }

    /**
     * Run `callback` inside the logger's request frame, which tags every
     * log call made within it with `requestId` (via {@link RequestIdProcessor}).
     *
     * Useful for background jobs, queue workers, and scheduled tasks that run
     * outside of the HTTP request lifecycle — anywhere you want a correlation
     * ID to appear on log records without threading it through every call site.
     *
     * The frame is entered whatever the config says, since it also carries
     * the ids of the user a request acts as. With the `requestId` processor
     * disabled no record is tagged with the id. The HTTP kernel passes
     * `null` for a request that was given no id.
     *
     * ```ts
     * await log().runWithRequestId('job-' + crypto.randomUUID(), async () => {
     *     log().info('Processing job...'); // extra.requestId is set automatically
     * });
     * ```
     */
    public runWithRequestId<CallbackReturn>(requestId: string | null, callback: () => CallbackReturn): CallbackReturn
    {
        return RequestLogFrame.run(requestId, callback);
    }

    /**
     * The request id the ambient `runWithRequestId` scope carries — the
     * one every record inside the scope is tagged with — or `null`
     * outside any scope and when the processor is disabled. The read
     * beside the write, so a consumer that wants to carry the id
     * somewhere records cannot go (a statement annotation) reads the
     * same source the records do.
     */
    public currentRequestId(): string | null
    {
        if (this.requestIdProcessor === null)
        {
            return null;
        }

        return this.requestIdProcessor.currentRequestId();
    }

    public setDefaultChannel(channelName: string): this
    {
        this.defaultChannelName = channelName;
        return this;
    }

    public setTransports(transports: readonly TransportContract[]): this
    {
        this.transports = transports;
        return this;
    }

    public addTransport(transport: TransportContract): this
    {
        this.transports = [...this.transports, transport];
        return this;
    }

    public setProcessors(processors: readonly ProcessorContract[]): this
    {
        this.processors = processors;
        return this;
    }

    public addProcessor(processor: ProcessorContract): this
    {
        this.processors = [...this.processors, processor];
        return this;
    }

    /**
     * Replaces the writer every record passes through before it reaches a
     * transport, which holds the masking rules. Called by
     * {@link LoggerConfigurator.apply} with the rules `logging.masking`
     * declares.
     */
    public setRecordWriter(recordWriter: LogRecordWriter): this
    {
        this.recordWriter = recordWriter;
        return this;
    }

    /**
     * `text` with the secrets written inside it hidden, under the masking
     * rules this logger writes records with. For text the framework
     * writes outside a record, so a line on stderr never shows a secret a
     * log record would have hidden.
     */
    public maskSecretsIn(text: string): string
    {
        return this.recordWriter.maskText(text);
    }

    public setQueueMaxSize(maxSize: number): this
    {
        this.logQueue.resize(this.resolveEffectiveQueueMaxSize(maxSize));
        return this;
    }

    public async flush(): Promise<void>
    {
        await this.logQueue.flush();

        await Promise.all(this.transports.map((transport) => transport.flush()));
    }

    public async close(): Promise<void>
    {
        await this.flush();

        await Promise.all(this.transports.map((transport) => transport.close()));
    }

    /**
     * Internal entry point used by {@link ChannelLogger} for non-fatal levels.
     * Builds the record, runs processors, gates on level, then enqueues for
     * async transport fan-out.
     */
    public dispatchFromChannel(
        channelName: string,
        level: LogLevel,
        message: string,
        context?: Readonly<Record<string, unknown>>
    ): void
    {
        if (!this.passesLevelGate(level, channelName))
        {
            return;
        }

        const record = this.buildRecord(channelName, level, message, context);
        const processedRecord = this.runProcessors(record);

        this.logQueue.enqueue({ delivery: QueuedRecordDelivery.EveryTransport, record: processedRecord });
    }

    /**
     * Synchronous escape hatch — bypasses the async queue and asks every
     * transport to write the record immediately (`writeImmediately()`).
     *
     * Returns what happened to the record, and leaves a record no
     * transport wrote to the caller: one whose record must not be lost
     * reports it another way, as the framework's reports of uncaught
     * failures do. `fatal()` does not come through here, since the logger
     * writes a fatal record no transport wrote to stderr itself
     * ({@link fatalFromChannel}).
     */
    public dispatchFromChannelSync(
        channelName: string,
        level: LogLevel,
        message: string,
        context?: Readonly<Record<string, unknown>>
    ): SynchronousDispatchOutcome
    {
        return this.dispatchImmediately(channelName, level, message, context, UnwrittenRecordFallback.LeftToCaller);
    }

    /**
     * Builds the record and asks every transport to write it immediately,
     * with `unwrittenRecordFallback` deciding who reports a record no
     * transport wrote.
     *
     * Processor failures are caught and diagnosed via `console.error`; the
     * record is still dispatched using whatever enrichment succeeded before the
     * failure so the message always reaches transports. Transport failures are
     * already swallowed individually by {@link writeImmediatelyThroughTransports}.
     */
    private dispatchImmediately(
        channelName: string,
        level: LogLevel,
        message: string,
        context: Readonly<Record<string, unknown>> | undefined,
        unwrittenRecordFallback: UnwrittenRecordFallback
    ): SynchronousDispatchOutcome
    {
        if (!this.passesLevelGate(level, channelName))
        {
            return SynchronousDispatchOutcome.BelowMinimumLevel;
        }

        const record = this.buildRecord(channelName, level, message, context);
        let processedRecord = record;

        try
        {
            processedRecord = this.runProcessors(record);
        }
        catch (processorError)
        {
            // eslint-disable-next-line no-console -- the logger cannot log its own failure through itself
            console.error(
                "[Voltis][Logging] A processor threw during sync dispatch — " +
                "writing record with partial enrichment only.",
                processorError
            );
        }

        return this.writeImmediatelyThroughTransports(processedRecord, unwrittenRecordFallback);
    }

    /**
     * Whether a record of `level` logged on `channelName` now would be
     * handed to a transport that keeps it: the level gate lets it through,
     * and at least one transport other than a null one takes records of
     * that level. A caller whose record must not be lost asks before it
     * logs through the queue, and reports another way when the answer is
     * no.
     */
    public wouldReachTransport(channelName: string, level: LogLevel): boolean
    {
        if (!this.passesLevelGate(level, channelName))
        {
            return false;
        }

        return this.transports.some(
            (transport) => transport instanceof NullTransport === false && level >= transport.minimumLevel
        );
    }

    private passesLevelGate(level: LogLevel, channelName: string): boolean
    {
        if (level === LogLevel.SILENT)
        {
            return false;
        }

        // Priority: channel-specific override → framework level → global minimum.
        // Framework channels are forbidden from appearing in the channels config
        // (enforced by LoggerConfigurator), so channel-specific and framework
        // paths are mutually exclusive.
        let effectiveMinimum: LogLevel;

        const channelOverride = this.channelLevels.get(channelName);

        if (channelOverride !== undefined)
        {
            effectiveMinimum = channelOverride;
        }
        else if (this.frameworkLevel !== null && isFrameworkChannel(channelName))
        {
            effectiveMinimum = this.frameworkLevel;
        }
        else
        {
            effectiveMinimum = this.minimumLevel;
        }

        // SILENT as a minimum is the "suppress all output" sentinel — no record
        // passes through regardless of its own level.
        if (effectiveMinimum === LogLevel.SILENT)
        {
            return false;
        }

        return level >= effectiveMinimum;
    }

    private buildRecord(
        channelName: string,
        level: LogLevel,
        message: string,
        context: Readonly<Record<string, unknown>> | undefined
    ): LogRecord
    {
        return {
            level: level,
            levelName: logLevelName(level),
            channel: channelName,
            // A message from code the types do not check may not be a
            // string; it is written as its text, so the record still reaches
            // every transport.
            message: LogValueNormaliser.toText(message),
            // Captured now: the record is written later, as the queue
            // drains, and a value changed or a request-owned object read
            // by then would show the wrong thing, or refuse the read.
            context: LogContextCapture.capture(context ?? {}),
            timestamp: Clock.now(),
            extra: {},
        };
    }

    private runProcessors(record: LogRecord): LogRecord
    {
        let currentRecord = record;

        for (const processor of this.processors)
        {
            currentRecord = processor.process(currentRecord);
        }

        return currentRecord;
    }

    /**
     * Hands one queued record to the transports it is for, each of which
     * must also take its level: every transport for the record of a log
     * call, and only the transports that answered `NotWritten` for a record
     * written immediately. A transport that fails is reported on stderr and
     * the rest still get the record.
     *
     * A record of `error` level or above that a transport failed on, and
     * that no transport took, is written to stderr as well, so an error is
     * never lost with its log: the failure line alone names the transport,
     * not what the record said. Lower levels are left out, since a full
     * disk fails every record, and echoing each one would flood stderr. A
     * record another transport wrote immediately counts as taken, and a
     * record the logger wrote to stderr when it was written immediately is
     * not written there again.
     */
    private async processQueuedRecord(queuedRecord: QueuedLogRecord): Promise<void>
    {
        const record = queuedRecord.record;

        // Written once, here, for every transport: each receives the same
        // record, its values readable and its secrets hidden.
        const writtenRecord = this.recordWriter.write(record);
        let hasBeenTaken = false;
        let isAlreadyOnStderr = false;
        let hasTransportFailed = false;

        if (queuedRecord.delivery === QueuedRecordDelivery.TransportsLeftUnwritten)
        {
            hasBeenTaken = queuedRecord.wasWrittenImmediately;
            isAlreadyOnStderr = queuedRecord.wasWrittenToStderr;
        }

        for (const transport of this.recipientsOf(queuedRecord))
        {
            if (record.level < transport.minimumLevel)
            {
                continue;
            }

            try
            {
                await transport.handle(writtenRecord);

                // A null transport is handed every record and keeps none.
                if (transport instanceof NullTransport === false)
                {
                    hasBeenTaken = true;
                }
            }
            catch (transportError)
            {
                hasTransportFailed = true;

                // eslint-disable-next-line no-console -- the logger cannot log its own failure through itself
                console.error(
                    `[Voltis][Logging] Transport failed while handling record (channel='${record.channel}', level=${record.levelName}):`,
                    transportError
                );
            }

            if (transport.bubble === false)
            {
                break;
            }
        }

        const isLostWithItsLog = hasTransportFailed && hasBeenTaken === false && isAlreadyOnStderr === false;

        if (isLostWithItsLog && record.level >= LogLevel.ERROR)
        {
            Logger.writeLostRecordToStderr(writtenRecord);
        }
    }

    /**
     * The transports a queued record is handed to, in the logger's order.
     * A record left for the transports that did not write it immediately
     * goes only to those of them the logger still has: one replaced since
     * (`setTransports()`) is no longer written to.
     */
    private recipientsOf(queuedRecord: QueuedLogRecord): readonly TransportContract[]
    {
        if (queuedRecord.delivery === QueuedRecordDelivery.EveryTransport)
        {
            return this.transports;
        }

        return this.transports.filter((transport) => queuedRecord.transports.includes(transport));
    }

    /**
     * Writes the record no transport took from the queue as one line on
     * stderr: its level, channel and message, and the name and message of
     * the error in its context when it holds one. The written record is
     * used, so every secret the masking rules name is already hidden.
     */
    private static writeLostRecordToStderr(writtenRecord: WrittenLogRecord): void
    {
        LastResortErrorWriter.writeLine(
            `[Voltis][Logging] No transport wrote this ${writtenRecord.levelName} record on channel ` +
            `'${writtenRecord.channel}', so it is written here: ${Logger.summariseForStderr(writtenRecord)}`
        );
    }

    /**
     * Writes the record no transport wrote immediately as one line on
     * stderr, in the form {@link writeLostRecordToStderr} gives a record.
     * The line says "immediately" because a transport that answered
     * `NotWritten` may still be handed the record from the queue, so the
     * same record can be on stderr and in that transport's output.
     */
    private static writeRecordNotWrittenImmediatelyToStderr(writtenRecord: WrittenLogRecord): void
    {
        LastResortErrorWriter.writeLine(
            `[Voltis][Logging] No transport wrote this ${writtenRecord.levelName} record on channel ` +
            `'${writtenRecord.channel}' immediately, so it is written here: ${Logger.summariseForStderr(writtenRecord)}`
        );
    }

    /** The written record's message, then the name and message of the error in its context when it holds one. */
    private static summariseForStderr(writtenRecord: WrittenLogRecord): string
    {
        const loggedError: unknown = writtenRecord.context["error"];

        if (typeof loggedError === "object" && loggedError !== null)
        {
            const errorName: unknown = Reflect.get(loggedError, "name");
            const errorMessage: unknown = Reflect.get(loggedError, "message");

            if (typeof errorName === "string" && typeof errorMessage === "string")
            {
                return `${writtenRecord.message} (${errorName}: ${errorMessage})`;
            }
        }

        return writtenRecord.message;
    }

    /**
     * Asks every transport that takes the record's level to write it
     * immediately, and queues it for the ones that answered `NotWritten`,
     * which receive it through `handle()` behind the records already
     * waiting. A transport that fails is reported on stderr, is handed
     * nothing later, and the rest are still asked.
     *
     * The record counts as written when a transport answered `Written`. A
     * transport that answers anything else has not written it. When none
     * wrote it and `unwrittenRecordFallback` asks for it, the record is
     * written to stderr before it is queued, and the queued copy says so.
     */
    private writeImmediatelyThroughTransports(
        record: LogRecord,
        unwrittenRecordFallback: UnwrittenRecordFallback
    ): SynchronousDispatchOutcome
    {
        const writtenRecord = this.recordWriter.write(record);
        const transportsLeftUnwritten: TransportContract[] = [];
        let hasBeenWritten = false;

        for (const transport of this.transports)
        {
            if (record.level < transport.minimumLevel)
            {
                continue;
            }

            try
            {
                if (transport.writeImmediately(writtenRecord) === ImmediateWriteOutcome.Written)
                {
                    hasBeenWritten = true;
                }
                else
                {
                    transportsLeftUnwritten.push(transport);
                }
            }
            catch (transportError)
            {
                // eslint-disable-next-line no-console -- the logger cannot log its own failure through itself
                console.error(
                    `[Voltis][Logging] Transport failed while writing a record immediately (channel='${record.channel}', level=${record.levelName}):`,
                    transportError
                );
            }

            if (transport.bubble === false)
            {
                break;
            }
        }

        const isWrittenToStderr = hasBeenWritten === false
            && unwrittenRecordFallback === UnwrittenRecordFallback.WriteToStderr;

        if (isWrittenToStderr)
        {
            Logger.writeRecordNotWrittenImmediatelyToStderr(writtenRecord);
        }

        if (transportsLeftUnwritten.length > 0)
        {
            this.logQueue.enqueue({
                delivery: QueuedRecordDelivery.TransportsLeftUnwritten,
                record: record,
                transports: transportsLeftUnwritten,
                wasWrittenImmediately: hasBeenWritten,
                wasWrittenToStderr: isWrittenToStderr,
            });
        }

        return hasBeenWritten ? SynchronousDispatchOutcome.Written : SynchronousDispatchOutcome.NotWritten;
    }

    private createQueue(maxSize: number): LogQueue<QueuedLogRecord>
    {
        return new LogQueue<QueuedLogRecord>({
            maxSize: this.resolveEffectiveQueueMaxSize(maxSize),
            processRecord: (queuedRecord) => this.processQueuedRecord(queuedRecord),
            onOverflow: (droppedThisCycle, totalDropped) => {
                this.dispatchFromChannelSync(
                    "Application",
                    LogLevel.ERROR,
                    `Log queue overflow: ${droppedThisCycle} record(s) dropped this cycle (${totalDropped} total). ` +
                    "Increase queue.maxSize in config/logging.ts to prevent data loss."
                );
            },
        });
    }

    /**
     * Non-positive values are rejected — they would make `LogQueue.enqueue`
     * treat the buffer as permanently full (`length >= 0`), silently dropping
     * every record. Match the constructor fallback so Phase 2 config mistakes
     * recover the same safe default as Phase 1.
     */
    private resolveEffectiveQueueMaxSize(candidate: number): number
    {
        return candidate > 0 ? candidate : Logger.DEFAULT_QUEUE_MAX_SIZE;
    }
}
