import { existsSync } from "node:fs";

import { Clock } from "@voltis/modules/DateTime/Clock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import type { IanaTimeZone } from "@voltis/modules/DateTime/Types/IanaTimeZone";
import { JsonFormatter } from "@voltis/modules/Logging/Formatters/JsonFormatter";
import { LogLevel, logLevelName } from "@voltis/modules/Logging/LogLevel";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import { LogRecordWriter } from "@voltis/modules/Logging/LogRecordWriter";
import { RotatingFileTransport } from "@voltis/modules/Logging/Transports/RotatingFileTransport";
import { DailyRotationStrategy } from "@voltis/modules/Logging/Transports/Rotation/DailyRotationStrategy";
import type { RotationStrategy } from "@voltis/modules/Logging/Transports/Rotation/RotationStrategy";
import { SizeRotationStrategy } from "@voltis/modules/Logging/Transports/Rotation/SizeRotationStrategy";
import { ControlFileClock } from "@voltis/modules/Logging/tests/fixtures/shared-log-file/ControlFileClock";
import { SharedLogControl } from "@voltis/modules/Logging/tests/fixtures/shared-log-file/SharedLogControl";
import { SharedLogLine } from "@voltis/modules/Logging/tests/fixtures/shared-log-file/SharedLogLine";

/**
 * What a writer is told to do, read from its command line by
 * `SharedLogWriter.settingsFrom()`.
 */
export type SharedLogWriterSettings = {
    readonly logPath: string;
    readonly strategy: RotationStrategy;
    readonly writerId: string;
    readonly lineCount: number | null;
    readonly syncEvery: number;
    readonly paddingLength: number;
    readonly goPath: string | null;
    readonly controlPath: string | null;
    readonly linesPerDay: number | null;
    readonly pausesAfterDay: boolean;
    readonly intervalMs: number;
};

/**
 * One writer process's work: it says `ready` once its transport is built,
 * waits for the go file, writes numbered lines to the shared log through a
 * RotatingFileTransport, closes the transport and says how many lines it
 * wrote. `main.ts` starts it, with the command line its header describes.
 */
export class SharedLogWriter
{
    private static readonly UTC_ZONE: IanaTimeZone = "UTC" as IanaTimeZone;

    /**
     * How many lines a writer steered by a control file writes at most, so a
     * stop that never comes cannot fill the disk.
     */
    private static readonly MOST_LINES_UNDER_CONTROL: number = 20_000;

    private readonly transport: RotatingFileTransport;
    private readonly linesByDay: Map<string, number> = new Map();

    public constructor(private readonly settings: SharedLogWriterSettings)
    {
        this.transport = new RotatingFileTransport({
            absolutePath: settings.logPath,
            formatter: new JsonFormatter(),
            rotationStrategy: settings.strategy,
        });
    }

    public static settingsFrom(commandLineArguments: readonly string[]): SharedLogWriterSettings
    {
        const namedValues = new Map<string, string>();

        for (const commandLineArgument of commandLineArguments)
        {
            const argumentMatch = /^--([a-z-]+)=(.*)$/u.exec(commandLineArgument);

            if (argumentMatch === null || argumentMatch[1] === undefined || argumentMatch[2] === undefined)
            {
                throw new Error(`The writer does not understand the argument ${JSON.stringify(commandLineArgument)}.`);
            }

            namedValues.set(argumentMatch[1], argumentMatch[2]);
        }

        return {
            logPath: SharedLogWriter.requiredText(namedValues, "log"),
            strategy: SharedLogWriter.strategyFrom(namedValues),
            writerId: SharedLogWriter.requiredText(namedValues, "writer"),
            lineCount: SharedLogWriter.countOrNull(namedValues, "lines"),
            syncEvery: SharedLogWriter.countOrNull(namedValues, "sync-every") ?? 0,
            paddingLength: SharedLogWriter.countOrNull(namedValues, "padding") ?? 40,
            goPath: namedValues.get("go") ?? null,
            controlPath: namedValues.get("control") ?? null,
            linesPerDay: SharedLogWriter.countOrNull(namedValues, "per-day"),
            pausesAfterDay: namedValues.get("pause-after-day") === "true",
            intervalMs: SharedLogWriter.countOrNull(namedValues, "interval-ms") ?? 0,
        };
    }

    private static strategyFrom(namedValues: ReadonlyMap<string, string>): RotationStrategy
    {
        const strategyName = SharedLogWriter.requiredText(namedValues, "strategy");
        const maxFiles = SharedLogWriter.countOrNull(namedValues, "max-files") ?? 0;

        if (strategyName === "size")
        {
            return new SizeRotationStrategy({
                maxBytes: SharedLogWriter.countOrNull(namedValues, "max-bytes") ?? 16 * 1024,
                maxFiles: maxFiles,
            });
        }
        else if (strategyName === "daily")
        {
            return new DailyRotationStrategy({ maxFiles: maxFiles });
        }

        throw new Error(`The writer has no strategy ${JSON.stringify(strategyName)}.`);
    }

    private static requiredText(namedValues: ReadonlyMap<string, string>, name: string): string
    {
        const value = namedValues.get(name);

        if (value === undefined || value.length === 0)
        {
            throw new Error(`The writer needs --${name}.`);
        }

        return value;
    }

    private static countOrNull(namedValues: ReadonlyMap<string, string>, name: string): number | null
    {
        const value = namedValues.get(name);

        if (value === undefined)
        {
            return null;
        }

        const count = Number(value);

        if (Number.isSafeInteger(count) === false || count < 0)
        {
            throw new Error(`The writer needs --${name} to be a whole number of at least 0, not ${JSON.stringify(value)}.`);
        }

        return count;
    }

    public async run(): Promise<void>
    {
        if (this.settings.controlPath !== null)
        {
            Clock.bind(new ControlFileClock(this.settings.controlPath));
        }

        console.log("ready");
        await this.waitForGo();

        let writtenLineCount = 0;

        while (this.shouldWriteAnother(writtenLineCount))
        {
            const timestamp = Clock.now();

            await this.writeLine(writtenLineCount, timestamp);
            writtenLineCount += 1;
            await this.countLineTowardsItsDay(timestamp);

            if (this.settings.intervalMs > 0)
            {
                await Bun.sleep(this.settings.intervalMs);
            }
        }

        await this.transport.close();
        console.log(`writer=${this.settings.writerId} wrote=${writtenLineCount}`);
    }

    /**
     * Writes one line, through the sync path for every `sync-every`-th line
     * and the async path otherwise.
     */
    private async writeLine(lineNumber: number, timestamp: Instant): Promise<void>
    {
        const loggedRecord: LogRecord = {
            level: LogLevel.INFO,
            levelName: logLevelName(LogLevel.INFO),
            channel: "SharedLog",
            message: SharedLogLine.messageOf(this.settings.writerId, lineNumber, this.settings.paddingLength),
            context: {},
            timestamp: timestamp,
            extra: {},
        };
        const record = LogRecordWriter.withoutMasking().write(loggedRecord);

        if (this.settings.syncEvery > 0 && (lineNumber + 1) % this.settings.syncEvery === 0)
        {
            this.transport.writeImmediately(record);

            return;
        }

        await this.transport.handle(record);
    }

    private shouldWriteAnother(writtenLineCount: number): boolean
    {
        if (this.settings.lineCount !== null && writtenLineCount >= this.settings.lineCount)
        {
            return false;
        }

        if (this.settings.controlPath === null)
        {
            return this.settings.lineCount !== null;
        }

        if (writtenLineCount >= SharedLogWriter.MOST_LINES_UNDER_CONTROL)
        {
            throw new Error(`Writer ${this.settings.writerId} wrote ${SharedLogWriter.MOST_LINES_UNDER_CONTROL} lines without being told to stop.`);
        }

        return SharedLogControl.read(this.settings.controlPath).stop === false;
    }

    /**
     * Counts the line towards its UTC day. At `per-day` lines it says so on
     * stdout, and with `pause-after-day` it then waits for another day.
     */
    private async countLineTowardsItsDay(timestamp: Instant): Promise<void>
    {
        if (this.settings.linesPerDay === null)
        {
            return;
        }

        const day = timestamp.atZone(SharedLogWriter.UTC_ZONE).date.toIso();
        const linesOfDay = (this.linesByDay.get(day) ?? 0) + 1;

        this.linesByDay.set(day, linesOfDay);

        if (linesOfDay !== this.settings.linesPerDay)
        {
            return;
        }

        console.log(`writer=${this.settings.writerId} day=${day}`);

        if (this.settings.pausesAfterDay)
        {
            await this.waitForAnotherDayThan(day);
        }
    }

    private async waitForAnotherDayThan(day: string): Promise<void>
    {
        while (this.settings.controlPath !== null)
        {
            const state = SharedLogControl.read(this.settings.controlPath);

            if (state.stop || Instant.fromIso(state.now).atZone(SharedLogWriter.UTC_ZONE).date.toIso() !== day)
            {
                return;
            }

            await Bun.sleep(5);
        }
    }

    private async waitForGo(): Promise<void>
    {
        while (this.settings.goPath !== null && existsSync(this.settings.goPath) === false)
        {
            await Bun.sleep(5);
        }
    }
}
