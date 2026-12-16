import { afterEach, beforeEach, test } from "bun:test";

import { LogMailDriver } from "#voltis/modules/Mail/Drivers/Log/LogMailDriver";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { installCapturingLogger, recordsCapturedOnChannel } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runMailDriverContract } from "#voltis/modules/Testing/Internal/Mail/MailDriverContract";

/**
 * The `log` driver held to the mail driver contract. It hands a mail to
 * the app's log, so what it handed over is read from there: the message
 * id of each record on the `Mail` channel, once the logger has flushed.
 */

let capture: { readonly transport: CapturingTransport; readonly restore: () => void };

/** The message id each record on the `Mail` channel carries, in the order the records were written. */
async function messageIdsWrittenToTheLog(): Promise<readonly string[]>
{
    return (await recordsCapturedOnChannel(capture.transport, "Mail"))
        .map((record) => String(record.context["messageId"]));
}

beforeEach(() =>
{
    capture = installCapturingLogger();
});

afterEach(() =>
{
    capture.restore();
});

runMailDriverContract({
    describeLabel: "LogMailDriver",
    test: test,
    createDriver: async () => ({
        driver: new LogMailDriver("primary"),
        messageIdsHandedOver: messageIdsWrittenToTheLog,
    }),
});
