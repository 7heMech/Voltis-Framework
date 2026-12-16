import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { Instant } from "voltis/datetime";

import { LoggerBootstrapper } from "#voltis/modules/Logging/Bootstrap/LoggerBootstrapper";
import type { Logger } from "#voltis/modules/Logging/Logger";
import type { LogRecord, WrittenLogRecord } from "#voltis/modules/Logging/LogRecord";
import { LogRecordWriter } from "#voltis/modules/Logging/LogRecordWriter";
import { LogLevel, logLevelName } from "#voltis/modules/Logging/LogLevel";
import {
    getGlobalLogger,
    resetGlobalLogger,
    setGlobalLogger,
} from "#voltis/modules/Logging/GlobalLoggerAccessor";
import type { TransportContract } from "#voltis/modules/Logging/Contracts/TransportContract";
import { ImmediateWriteOutcome } from "#voltis/modules/Logging/Enums/ImmediateWriteOutcome";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { RequestIdProcessor } from "#voltis/modules/Logging/Processors/RequestIdProcessor";

/**
 * Ensure a default Logger is published to the global slot, idempotently.
 *
 * Tests that exercise framework code which calls `log()` (e.g. HttpKernel's
 * error path, Server lifecycle) need a Logger to be present. Production sets
 * one in Application's constructor; unit tests don't construct Application.
 *
 * Safe to call from any test setup — it returns the existing logger if one is
 * already bound, or creates a fresh INFO-level console logger if not.
 */
export function ensureTestLoggerBootstrapped(): Logger
{
    try
    {
        return getGlobalLogger();
    }
    catch
    {
        return new LoggerBootstrapper().bootDefault();
    }
}

/** One record a {@link CapturingTransport} captured, by what a test asserts on. */
export type CapturedLogEntry = {
    readonly message: string;
    readonly context: unknown;
};

/**
 * In-memory transport that captures every record it receives. Pass a fresh
 * instance into {@link installCapturingLogger} when a test needs to assert
 * what the framework actually logged.
 *
 * `records()` holds each record as the log call made it, with the values
 * the call passed (an `Error` is the object that was thrown) and nothing
 * masked, so a suite asserts on what the code under test logged.
 * `writtenRecords()` holds the same records as the logger wrote them for
 * the transports, each value in its plain form and its secrets hidden: for
 * a suite about what reaches an output.
 */
export class CapturingTransport implements TransportContract
{
    public readonly minimumLevel: LogLevel = LogLevel.DEBUG;
    public readonly bubble: boolean = true;

    private readonly capturedRecords: LogRecord[] = [];
    private readonly capturedWrittenRecords: WrittenLogRecord[] = [];

    public records(): readonly LogRecord[]
    {
        return this.capturedRecords;
    }

    public writtenRecords(): readonly WrittenLogRecord[]
    {
        return this.capturedWrittenRecords;
    }

    public clear(): void
    {
        this.capturedRecords.length = 0;
        this.capturedWrittenRecords.length = 0;
    }

    public handle(record: WrittenLogRecord): Promise<void>
    {
        this.capture(record);
        return Promise.resolve();
    }

    public writeImmediately(record: WrittenLogRecord): ImmediateWriteOutcome
    {
        this.capture(record);

        // Captured in memory, which is all this transport ever does with a record.
        return ImmediateWriteOutcome.Written;
    }

    private capture(record: WrittenLogRecord): void
    {
        this.capturedRecords.push(record.asLogged());
        this.capturedWrittenRecords.push(record);
    }

    public flush(): Promise<void>
    {
        return Promise.resolve();
    }

    public close(): Promise<void>
    {
        return Promise.resolve();
    }
}

/**
 * A transport that cannot write a record before it returns, as one that
 * sends records over a network cannot. It answers `NotWritten` to
 * `writeImmediately()`, keeping what it was asked in
 * `askedToWriteImmediately`, and takes its records through `handle()`,
 * keeping them in `handed`. Built with a `handleFailure`, its `handle()`
 * rejects with it and takes nothing.
 *
 * For a suite about what the logger does with a record no transport could
 * write immediately: whether it counts as written, and when and to whom
 * it is handed afterwards.
 */
export class CannotWriteImmediatelyTransport implements TransportContract
{
    public readonly minimumLevel: LogLevel;
    public readonly bubble: boolean;
    public readonly askedToWriteImmediately: WrittenLogRecord[] = [];
    public readonly handed: WrittenLogRecord[] = [];
    private readonly handleFailure: Error | null;

    public constructor(options: {
        readonly minimumLevel?: LogLevel;
        readonly bubble?: boolean;
        readonly handleFailure?: Error;
    } = {})
    {
        this.minimumLevel = options.minimumLevel ?? LogLevel.DEBUG;
        this.bubble = options.bubble ?? true;
        this.handleFailure = options.handleFailure ?? null;
    }

    public handle(record: WrittenLogRecord): Promise<void>
    {
        if (this.handleFailure !== null)
        {
            return Promise.reject(this.handleFailure);
        }

        this.handed.push(record);

        return Promise.resolve();
    }

    public writeImmediately(record: WrittenLogRecord): ImmediateWriteOutcome
    {
        this.askedToWriteImmediately.push(record);

        return ImmediateWriteOutcome.NotWritten;
    }

    public flush(): Promise<void>
    {
        return Promise.resolve();
    }

    public close(): Promise<void>
    {
        return Promise.resolve();
    }
}

/**
 * Replace the global Logger with one whose only transport is a
 * {@link CapturingTransport}, so a test can assert on captured records
 * without depending on the formatter output reaching the terminal.
 *
 * Returns both the capturing transport and a `restore()` callback the test
 * should invoke in `finally` to put the previous Logger back.
 */
export function installCapturingLogger(): {
    readonly transport: CapturingTransport;
    readonly restore: () => void;
}
{
    const previousLogger = (() => {
        try { return getGlobalLogger(); }
        catch { return null; }
    })();

    resetGlobalLogger();

    const capturingTransport = new CapturingTransport();
    const bootstrapper = new LoggerBootstrapper();
    const capturingLogger = bootstrapper.bootDefault();

    capturingLogger.setTransports([capturingTransport]);
    capturingLogger.setProcessors([]);

    return {
        transport: capturingTransport,
        restore: function() {
            resetGlobalLogger();

            if (previousLogger !== null)
            {
                setGlobalLogger(previousLogger);
            }
        },
    };
}

/**
 * Wait for any queued log records to drain through their transports. Useful
 * after asserting that an action triggered a log call so the assertion does
 * not race against the next event-loop tick.
 */
export async function flushTestLogger(): Promise<void>
{
    await log().flush();
}

/** The warnings `transport` has captured once the logger flushes, by message and context. */
export async function warningsCapturedBy(transport: CapturingTransport): Promise<readonly CapturedLogEntry[]>
{
    return await capturedAtLevel(transport, LogLevel.WARN);
}

/** The errors `transport` has captured once the logger flushes, by message and context. */
export async function errorsCapturedBy(transport: CapturingTransport): Promise<readonly CapturedLogEntry[]>
{
    return await capturedAtLevel(transport, LogLevel.ERROR);
}

/**
 * Gives the global logger a request id processor, as the
 * `logging.processors.requestId` setting does by default in a booted
 * app, so `log().runWithRequestId()` scopes a request id and every
 * record logged inside it carries that id as `extra.requestId`. The
 * capturing logger has none until this is called. Returns the processor.
 */
export function enableRequestIdsOnTestLogger(): RequestIdProcessor
{
    const processor = new RequestIdProcessor();

    getGlobalLogger().setRequestIdProcessor(processor).setProcessors([processor]);

    return processor;
}

/**
 * Every record `transport` has captured on the channel named
 * `channelName`, at any level, once the logger flushes, in the order
 * they were logged: for a suite that pins how many entries a channel
 * wrote, at which levels, and what each carries.
 */
export async function recordsCapturedOnChannel(transport: CapturingTransport, channelName: string): Promise<readonly LogRecord[]>
{
    await flushTestLogger();

    return transport.records().filter((record) => record.channel === channelName);
}

async function capturedAtLevel(transport: CapturingTransport, level: LogLevel): Promise<readonly CapturedLogEntry[]>
{
    await flushTestLogger();

    return transport.records()
        .filter((record) => record.level === level)
        .map((record) => ({ message: record.message, context: record.context }));
}

/**
 * Build a {@link LogRecord} with sensible defaults — useful in tests that
 * exercise formatters, transports, or processors without going through the
 * full Logger dispatch pipeline. Override any field via the partial argument.
 */
export function createTestLogRecord(overrides: Partial<LogRecord> = {}): LogRecord
{
    const level = overrides.level ?? LogLevel.INFO;

    return {
        level: level,
        levelName: overrides.levelName ?? logLevelName(level),
        channel: overrides.channel ?? "Test",
        message: overrides.message ?? "test message",
        context: overrides.context ?? {},
        timestamp: overrides.timestamp ?? Instant.fromIso("2026-05-01T08:36:04.182Z"),
        extra: overrides.extra ?? {},
    };
}

/**
 * Build a {@link WrittenLogRecord}, the record a formatter, a transport
 * and a rotation strategy receive, from the same defaults and overrides as
 * {@link createTestLogRecord}: its values are written as the logger writes
 * them, and nothing is masked, so a test of how a value is formatted reads
 * the value it passed. A suite about masking builds its own writer.
 */
export function createWrittenTestLogRecord(overrides: Partial<LogRecord> = {}): WrittenLogRecord
{
    return LogRecordWriter.withoutMasking().write(createTestLogRecord(overrides));
}

/**
 * Create a fresh temporary directory under the OS tmpdir for tests that exercise
 * file-writing transports. Returns the absolute path; callers must remove it
 * via {@link removeTempLogDirectory} in `afterEach`/`afterAll` to keep the
 * filesystem tidy.
 */
export function createTempLogDirectory(prefix: string = "voltis-logging-test-"): string
{
    return mkdtempSync(joinPath(tmpdir(), prefix));
}

/**
 * Remove a directory created by {@link createTempLogDirectory}. Safe to call
 * even when the directory does not exist (e.g. when a test failed before it
 * was created); errors are swallowed because the cleanup must never fail the
 * test that ran before it.
 */
export function removeTempLogDirectory(absolutePath: string): void
{
    try
    {
        rmSync(absolutePath, { recursive: true, force: true });
    }
    catch
    {
        // intentional no-op — cleanup must never throw.
    }
}
