import { afterEach, describe, expect, test } from "bun:test";

import { log } from "@voltis/modules/Logging/Helpers/log";
import {
    enableRequestIdsOnTestLogger,
    errorsCapturedBy,
    installCapturingLogger,
    recordsCapturedOnChannel,
    warningsCapturedBy,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * What a suite reads back from the capturing logger. A record reaches
 * the transport only once the logger flushes, so each read flushes first:
 * a suite that logs and reads at once never races the logger's queue.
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
