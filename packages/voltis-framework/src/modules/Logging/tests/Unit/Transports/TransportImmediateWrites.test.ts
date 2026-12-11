import { readFileSync } from "node:fs";
import { join as joinPath } from "node:path";

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import type { TransportContract } from "#voltis/modules/Logging/Contracts/TransportContract";
import { ImmediateWriteOutcome } from "#voltis/modules/Logging/Enums/ImmediateWriteOutcome";
import { JsonFormatter } from "#voltis/modules/Logging/Formatters/JsonFormatter";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import type { WrittenLogRecord } from "#voltis/modules/Logging/LogRecord";
import { AbstractTransport } from "#voltis/modules/Logging/Transports/AbstractTransport";
import { ConsoleTransport } from "#voltis/modules/Logging/Transports/ConsoleTransport";
import { FileTransport } from "#voltis/modules/Logging/Transports/FileTransport";
import { NullTransport } from "#voltis/modules/Logging/Transports/NullTransport";
import { DailyRotationStrategy } from "#voltis/modules/Logging/Transports/Rotation/DailyRotationStrategy";
import { RotatingFileTransport } from "#voltis/modules/Logging/Transports/RotatingFileTransport";
import {
    createTempLogDirectory,
    createWrittenTestLogRecord,
    removeTempLogDirectory,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * What each built-in transport answers when the logger asks it to write a
 * record immediately. The logger counts a record as written on that answer
 * alone, and the framework writes a fatal failure's record to stderr as
 * well when no transport answered `Written`. So a transport that answered
 * `Written` for a line it had not written would let that record be lost,
 * and one that answered `NotWritten` for a line it had written would have
 * the same record handed to it a second time.
 *
 * Each case that expects `Written` also reads the line back at the moment
 * the answer comes, since the answer is only true if the write has
 * finished. The last cases pin that neither way of writing a transport has
 * a default answer to inherit.
 */

/** A class that leaves the method out, which the compiler refuses. */
// @ts-expect-error A transport must implement writeImmediately(), which the contract requires of every transport.
class TransportThatOmitsTheImmediateWrite implements TransportContract
{
    public readonly minimumLevel: LogLevel = LogLevel.DEBUG;

    public readonly bubble: boolean = true;

    public handle(_record: WrittenLogRecord): Promise<void>
    {
        return Promise.resolve();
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

/** A subclass that leaves the base's immediate write out, which the compiler refuses too. */
// @ts-expect-error A subclass of AbstractTransport must implement writeFormattedRecordImmediately(), which has no default.
class SubclassThatOmitsTheImmediateWrite extends AbstractTransport
{
    protected async writeFormattedRecord(): Promise<void>
    {
        return;
    }
}

describe("what each built-in transport answers to an immediate write", () =>
{
    let temporaryDirectory: string;
    let logFilePath: string;

    beforeEach(() =>
    {
        temporaryDirectory = createTempLogDirectory("voltis-immediate-write-");
        logFilePath = joinPath(temporaryDirectory, "app.log");
    });

    afterEach(() =>
    {
        removeTempLogDirectory(temporaryDirectory);
    });

    test("ConsoleTransport answers Written, with the line already handed to the console", () =>
    {
        const consoleLines: string[] = [];
        const consoleLogSpy = spyOn(console, "log").mockImplementation((line: string) =>
        {
            consoleLines.push(line);
        });

        try
        {
            const transport = new ConsoleTransport({ formatter: new JsonFormatter() });
            const answer = transport.writeImmediately(createWrittenTestLogRecord({ message: "console-line" }));

            expect(answer).toBe(ImmediateWriteOutcome.Written);
            expect(consoleLines.some((line) => line.includes("console-line"))).toBe(true);
        }
        finally
        {
            consoleLogSpy.mockRestore();
        }
    });

    test("FileTransport answers Written, with the line already in the file", () =>
    {
        const transport = new FileTransport({ absolutePath: logFilePath, formatter: new JsonFormatter() });
        const answer = transport.writeImmediately(createWrittenTestLogRecord({ message: "file-line" }));

        expect(answer).toBe(ImmediateWriteOutcome.Written);
        expect(readFileSync(logFilePath, "utf8")).toContain("file-line");
    });

    test("RotatingFileTransport answers Written, with the line already in the live file", () =>
    {
        const transport = new RotatingFileTransport({
            absolutePath: logFilePath,
            formatter: new JsonFormatter(),
            rotationStrategy: new DailyRotationStrategy(),
        });
        const answer = transport.writeImmediately(createWrittenTestLogRecord({ message: "rotating-line" }));

        expect(answer).toBe(ImmediateWriteOutcome.Written);
        expect(readFileSync(logFilePath, "utf8")).toContain("rotating-line");
    });

    test("NullTransport answers NotWritten: it is handed every record and writes none", () =>
    {
        const answer = new NullTransport().writeImmediately(createWrittenTestLogRecord({ message: "discarded" }));

        expect(answer).toBe(ImmediateWriteOutcome.NotWritten);
    });

    test("a class that implements the contract without writeImmediately() is refused by the compiler, and has no such method at run time", () =>
    {
        const omitted = new TransportThatOmitsTheImmediateWrite() as unknown as { writeImmediately: unknown };

        // The class above is what this case pins; at run time it shows
        // there is no inherited answer the logger could have counted.
        expect(omitted.writeImmediately).toBeUndefined();
    });

    test("a subclass of AbstractTransport that leaves its immediate write out is refused by the compiler, and has none at run time", () =>
    {
        const omitted = new SubclassThatOmitsTheImmediateWrite({ formatter: new JsonFormatter() }) as unknown as {
            writeFormattedRecordImmediately: unknown;
        };

        expect(omitted.writeFormattedRecordImmediately).toBeUndefined();
    });
});
