import { afterEach, describe, expect, test } from "bun:test";

import { log } from "@voltis/modules/Logging/Helpers/log";
import { errorsCapturedBy, installCapturingLogger, warningsCapturedBy } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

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
});
