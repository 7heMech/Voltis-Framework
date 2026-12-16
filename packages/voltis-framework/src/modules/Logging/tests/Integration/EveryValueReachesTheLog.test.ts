import { readFileSync } from "node:fs";
import { join as joinPath } from "node:path";

import { LocalDate } from "voltis/datetime";

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { JsonFormatter } from "#voltis/modules/Logging/Formatters/JsonFormatter";
import { PrettyFormatter } from "#voltis/modules/Logging/Formatters/PrettyFormatter";
import { Logger } from "#voltis/modules/Logging/Logger";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import type { TransportContract } from "#voltis/modules/Logging/Contracts/TransportContract";
import { ConsoleTransport } from "#voltis/modules/Logging/Transports/ConsoleTransport";
import { FileTransport } from "#voltis/modules/Logging/Transports/FileTransport";
import {
    createTempLogDirectory,
    removeTempLogDirectory,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * Anything a log call is given reaches the log, through a real logger, its
 * queue and its transports: a JSON file and the console in the pretty
 * format. It guards against a date written as `{}`, a `bigint` anywhere
 * losing the whole record, and a message that is not a string making the
 * pretty formatter throw: it logs every kind of value, and a non-string
 * message, and pins that each reaches both outputs in its readable form,
 * with no record lost.
 */

class Money
{
    public constructor(public readonly amount: number, public readonly currency: string) {}
}

function retryPayment(): number
{
    return 1;
}

/** A context holding every kind of value the formatters once dropped, emptied or failed on. */
function contextOfEveryKind(): Record<string, unknown>
{
    return {
        date: new Date(0),
        localDate: LocalDate.of(2026, 12, 7),
        url: new URL("https://example.com/orders?page=2"),
        lookup: new Map([["a", 1]]),
        members: new Set([1, 2]),
        orderId: 9007199254740993n,
        nested: { totals: [12n] },
        notANumber: Number.NaN,
        missing: undefined,
        bytes: Buffer.from("ab"),
        callback: retryPayment,
        marker: Symbol("marker"),
        pending: Promise.resolve(1),
        money: new Money(5, "GBP"),
        failure: Object.assign(new Error("connect refused"), { code: "ECONNREFUSED", errno: -61 }),
    };
}

function loggerWith(transport: TransportContract): Logger
{
    return new Logger({
        minimumLevel: LogLevel.DEBUG,
        defaultChannel: "Test",
        transports: [transport],
        processors: [],
        queueMaxSize: 100,
    });
}

describe("Every value reaches the log (integration)", () => {
    let temporaryDirectory: string;
    let logFilePath: string;
    let transportFailures: unknown[][];
    let consoleErrorSpy: ReturnType<typeof spyOn>;

    beforeEach(() => {
        temporaryDirectory = createTempLogDirectory();
        logFilePath = joinPath(temporaryDirectory, "storage", "logs", "app.log");
        transportFailures = [];
        consoleErrorSpy = spyOn(console, "error").mockImplementation((...failure: unknown[]) => {
            transportFailures.push(failure);
        });
    });

    afterEach(() => {
        consoleErrorSpy.mockRestore();
        removeTempLogDirectory(temporaryDirectory);
    });

    test("a JSON file record holds every kind of value in its readable form, and none is lost", async () => {
        const logger = loggerWith(new FileTransport({ absolutePath: logFilePath, formatter: new JsonFormatter() }));

        logger.channel("Billing").info("Every kind of value", contextOfEveryKind());
        await logger.close();

        const lines = readFileSync(logFilePath, "utf8").split("\n").filter((line) => line.length > 0);
        expect(transportFailures).toEqual([]);
        expect(lines).toHaveLength(1);

        const context = JSON.parse(lines[0]!).context;

        expect(context).toMatchObject({
            date: "1970-01-01T00:00:00.000Z",
            localDate: "2026-12-07",
            url: "https://example.com/orders?page=2",
            lookup: { "@class": "Map", entries: [["a", 1]] },
            members: { "@class": "Set", values: [1, 2] },
            orderId: "9007199254740993",
            nested: { totals: ["12"] },
            notANumber: "[NaN]",
            missing: "[undefined]",
            bytes: { "@class": "Buffer", length: 2, values: [97, 98] },
            callback: "[Function: retryPayment]",
            marker: "Symbol(marker)",
            pending: "[Promise]",
            money: { "@class": "Money", amount: 5, currency: "GBP" },
        });
        expect(context.failure.properties).toEqual({ code: "ECONNREFUSED", errno: -61 });
    });

    test("the pretty console line shows every kind of value in the same readable form", async () => {
        const printedLines: string[] = [];
        const consoleLogSpy = spyOn(console, "log").mockImplementation((printed: unknown) => {
            printedLines.push(String(printed));
        });

        try
        {
            const logger = loggerWith(new ConsoleTransport({ formatter: new PrettyFormatter({ timestampFormat: "iso" }) }));

            logger.channel("Billing").info("Every kind of value", contextOfEveryKind());
            await logger.close();
        }
        finally
        {
            consoleLogSpy.mockRestore();
        }

        const printed = printedLines.join("\n");

        expect(transportFailures).toEqual([]);
        expect(printed).toContain('date="1970-01-01T00:00:00.000Z"');
        expect(printed).toContain('lookup={"@class":"Map","entries":[["a",1]]}');
        expect(printed).toContain('orderId="9007199254740993"');
        expect(printed).toContain('nested={"totals":["12"]}');
        expect(printed).toContain('missing="[undefined]"');
        expect(printed).toContain('callback="[Function: retryPayment]"');
        expect(printed).toContain('failure=Error: connect refused\n    properties={ code="ECONNREFUSED", errno=-61 }');
    });

    test("a message that is not a string, from code the types do not check, is written as its text in both formats", async () => {
        const printedLines: string[] = [];
        const consoleLogSpy = spyOn(console, "log").mockImplementation((printed: unknown) => {
            printedLines.push(String(printed));
        });
        const untypedMessage = { orderId: 5n } as unknown as string;

        try
        {
            const logger = new Logger({
                minimumLevel: LogLevel.DEBUG,
                defaultChannel: "Test",
                transports: [
                    new FileTransport({ absolutePath: logFilePath, formatter: new JsonFormatter() }),
                    new ConsoleTransport({ formatter: new PrettyFormatter({ timestampFormat: "iso" }) }),
                ],
                processors: [],
                queueMaxSize: 100,
            });

            logger.info(untypedMessage);
            await logger.close();
        }
        finally
        {
            consoleLogSpy.mockRestore();
        }

        const lines = readFileSync(logFilePath, "utf8").split("\n").filter((line) => line.length > 0);

        expect(transportFailures).toEqual([]);
        expect(JSON.parse(lines[0]!).message).toBe('{"orderId":"5"}');
        expect(printedLines.join("\n")).toContain('INFO   {"orderId":"5"}');
    });
});
