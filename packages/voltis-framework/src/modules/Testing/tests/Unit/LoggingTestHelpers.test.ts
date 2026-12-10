import { afterEach, describe, expect, test } from "bun:test";

import { log } from "@voltis/modules/Logging/Helpers/log";
import { ImmediateWriteOutcome } from "@voltis/modules/Logging/Enums/ImmediateWriteOutcome";
import { LogValueNormaliser } from "@voltis/modules/Logging/Formatters/LogValueNormaliser";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import {
    CannotWriteImmediatelyTransport,
    CapturingTransport,
    createTestLogRecord,
    createWrittenTestLogRecord,
    enableRequestIdsOnTestLogger,
    errorsCapturedBy,
    flushTestLogger,
    installCapturingLogger,
    recordsCapturedOnChannel,
    warningsCapturedBy,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * What a suite reads back from the capturing logger. A record reaches
 * the transport only once the logger flushes, so each read flushes first:
 * a suite that logs and reads at once never races the logger's queue.
 *
 * The capturing transport keeps each record twice: as the log call made
 * it, which is what most suites assert on, and as the logger wrote it for
 * the transports, with its secrets hidden. This file pins which reader
 * gives which, and the record `createWrittenTestLogRecord()` builds for a
 * formatter's or a transport's test.
 */

const loggerRestorers: (() => void)[] = [];

function installLogger(): ReturnType<typeof installCapturingLogger>["transport"]
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    return transport;
}

afterEach(() =>
{
    for (const restore of loggerRestorers.splice(0))
    {
        restore();
    }
});

describe("the capturing logger's readers", () => {
    test("warningsCapturedBy() reads only the warnings, by message and context, flushing what was just logged", async () => {
        const transport = installLogger();

        log().info("an aside");
        log().warn("a warning", { droppedEventCount: 2 });
        log().error("an error");

        expect(await warningsCapturedBy(transport)).toEqual([{ message: "a warning", context: { droppedEventCount: 2 } }]);
    });

    test("errorsCapturedBy() reads only the errors, by message and context, flushing what was just logged", async () => {
        const transport = installLogger();

        log().warn("a warning");
        log().error("an error", { hookPosition: 1 });

        expect(await errorsCapturedBy(transport)).toEqual([{ message: "an error", context: { hookPosition: 1 } }]);
    });

    test("with nothing logged at the level asked for, each reads an empty list", async () => {
        const transport = installLogger();

        log().info("an aside");

        expect(await warningsCapturedBy(transport)).toEqual([]);
        expect(await errorsCapturedBy(transport)).toEqual([]);
    });

    test("recordsCapturedOnChannel() reads every level on the one channel named, in the order logged, flushing first", async () => {
        const transport = installLogger();

        log().channel("Queue").warn("first on the channel");
        log().channel("Database").error("on another channel");
        log().info("on the default channel");
        log().channel("Queue").info("second on the channel", { attempt: 2 });

        const records = await recordsCapturedOnChannel(transport, "Queue");

        expect(records.map((record) => [record.levelName, record.message, record.context])).toEqual([
            ["WARN", "first on the channel", {}],
            ["INFO", "second on the channel", { attempt: 2 }],
        ]);
    });

    test("enableRequestIdsOnTestLogger() makes runWithRequestId() stamp each record logged inside it, and no other", async () => {
        const transport = installLogger();

        enableRequestIdsOnTestLogger();
        log().runWithRequestId("request-1", () =>
        {
            log().channel("Queue").info("inside the request");
        });
        log().channel("Queue").info("outside any request");

        const records = await recordsCapturedOnChannel(transport, "Queue");

        expect(records.map((record) => [record.message, record.extra["requestId"]])).toEqual([
            ["inside the request", "request-1"],
            ["outside any request", undefined],
        ]);
    });

    test("without enableRequestIdsOnTestLogger(), the capturing logger stamps no request id", async () => {
        const transport = installLogger();

        log().runWithRequestId("request-1", () =>
        {
            log().channel("Queue").info("inside the request");
        });

        const records = await recordsCapturedOnChannel(transport, "Queue");

        expect(records.map((record) => record.extra["requestId"])).toEqual([undefined]);
    });

    test("recordsCapturedOnChannel() reads an empty list for a channel nothing was logged on", async () => {
        const transport = installLogger();

        log().channel("Database").error("on another channel");

        expect(await recordsCapturedOnChannel(transport, "Queue")).toEqual([]);
    });
});

describe("the capturing transport's two views of a record", () => {
    test("records() holds each record as the log call made it: live values, and nothing masked", async () => {
        const transport = installLogger();
        const thrown = new RangeError("out of range");

        log().error("failed: password=hunter2", { token: "tok_1", error: thrown });
        await flushTestLogger();

        expect(transport.records()).toHaveLength(1);
        expect(transport.records()[0]?.message).toBe("failed: password=hunter2");
        expect(transport.records()[0]?.context["token"]).toBe("tok_1");
        expect(transport.records()[0]?.context["error"]).toBe(thrown);
    });

    test("writtenRecords() holds the same records as the transports receive them: plain values, with secrets hidden", async () => {
        const transport = installLogger();

        log().error("failed: password=hunter2", { token: "tok_1", error: new RangeError("out of range") });
        await flushTestLogger();

        const written = transport.writtenRecords()[0];

        expect(transport.writtenRecords()).toHaveLength(1);
        expect(written?.message).toBe("failed: password=[hidden]");
        expect(written?.context["token"]).toBe("[hidden]");
        expect(LogValueNormaliser.isSerialisedException(written?.context["error"])).toBe(true);
        expect(written?.asLogged()).toBe(transport.records()[0]);
    });

    test("the two views hold the same records in the same order, from the queued path and the synchronous one", async () => {
        const transport = installLogger();

        log().info("first");
        log().fatal("second, written at once");
        log().warn("third");
        await flushTestLogger();

        expect(transport.records().map((record) => record.message)).toEqual(["second, written at once", "first", "third"]);
        expect(transport.writtenRecords().map((record) => record.asLogged())).toEqual([...transport.records()]);
    });

    test("clear() empties both views", async () => {
        const transport = installLogger();

        log().info("to be cleared");
        await flushTestLogger();
        transport.clear();

        expect(transport.records()).toEqual([]);
        expect(transport.writtenRecords()).toEqual([]);
    });

    test("a transport handed a written record directly captures it and the record it was written from", () => {
        const transport = new CapturingTransport();
        const record = createWrittenTestLogRecord({ message: "handed over" });

        const answer = transport.writeImmediately(record);

        expect(transport.writtenRecords()).toEqual([record]);
        expect(transport.records()).toEqual([record.asLogged()]);
        // A suite reads a fatal record from this transport as soon as it
        // is logged, so the logger must count it as written and never
        // hand it a second copy from the queue.
        expect(answer).toBe(ImmediateWriteOutcome.Written);
    });
});

describe("the transport that cannot write immediately", () => {
    test("answers NotWritten and keeps what it was asked, taking nothing until handle() is called", () => {
        const transport = new CannotWriteImmediatelyTransport();
        const record = createWrittenTestLogRecord({ message: "asked at once" });

        expect(transport.writeImmediately(record)).toBe(ImmediateWriteOutcome.NotWritten);
        expect(transport.askedToWriteImmediately).toEqual([record]);
        expect(transport.handed).toEqual([]);
    });

    test("keeps each record handle() is given, apart from the ones it was only asked to write immediately", async () => {
        const transport = new CannotWriteImmediatelyTransport();
        const record = createWrittenTestLogRecord({ message: "from the queue" });

        await transport.handle(record);

        expect(transport.handed).toEqual([record]);
        expect(transport.askedToWriteImmediately).toEqual([]);
    });

    test("built with a failure, its handle() rejects with that failure and takes nothing", async () => {
        const failure = new Error("the tracker is unreachable");
        const transport = new CannotWriteImmediatelyTransport({ handleFailure: failure });

        await expect(transport.handle(createWrittenTestLogRecord())).rejects.toBe(failure);
        expect(transport.handed).toEqual([]);
    });

    test("takes every level and lets the fan-out go on by default, and the level and bubble it is built with otherwise", () => {
        const byDefault = new CannotWriteImmediatelyTransport();
        const configured = new CannotWriteImmediatelyTransport({ minimumLevel: LogLevel.FATAL, bubble: false });

        expect(byDefault.minimumLevel).toBe(LogLevel.DEBUG);
        expect(byDefault.bubble).toBe(true);
        expect(configured.minimumLevel).toBe(LogLevel.FATAL);
        expect(configured.bubble).toBe(false);
    });
});

describe("createWrittenTestLogRecord()", () => {
    test("builds a record with the same defaults as createTestLogRecord()", () => {
        const logged = createTestLogRecord();
        const written = createWrittenTestLogRecord();

        expect(written.level).toBe(logged.level);
        expect(written.levelName).toBe(logged.levelName);
        expect(written.channel).toBe(logged.channel);
        expect(written.message).toBe(logged.message);
        expect(written.timestamp.equals(logged.timestamp)).toBe(true);
        expect(written.context).toEqual({});
        expect(written.extra).toEqual({});
    });

    test("takes the same overrides, and writes each value in the plain form a log writes", () => {
        const written = createWrittenTestLogRecord({
            level: LogLevel.ERROR,
            channel: "Billing",
            message: "refused",
            context: { when: new Date(0), error: new Error("boom") },
            extra: { seen: new Set(["a"]) },
        });

        expect(written.level).toBe(LogLevel.ERROR);
        expect(written.channel).toBe("Billing");
        expect(written.message).toBe("refused");
        expect(written.context["when"]).toBe("1970-01-01T00:00:00.000Z");
        expect(LogValueNormaliser.isSerialisedException(written.context["error"])).toBe(true);
        expect(written.extra).toEqual({ seen: { "@class": "Set", values: ["a"] } });
    });

    test("masks nothing, so a test of how a value is formatted reads the value it passed", () => {
        const written = createWrittenTestLogRecord({
            message: "password=hunter2",
            context: { token: "tok_1", note: "Bearer abc.def.ghi" },
        });

        expect(written.message).toBe("password=hunter2");
        expect(written.context).toEqual({ token: "tok_1", note: "Bearer abc.def.ghi" });
    });

    test("reaches the record it was written from, holding the overrides as they were passed", () => {
        const thrown = new Error("boom");
        const written = createWrittenTestLogRecord({ context: { error: thrown } });

        expect(written.asLogged().context["error"]).toBe(thrown);
    });
});
