import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import { writeJobExceptionReport } from "@voltis/modules/Job/ExceptionHandling/writeJobExceptionReport";
import type { JobContext } from "@voltis/modules/Job/JobContext";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { TestJobContexts } from "@voltis/modules/Testing/Internal/Job/TestJobContexts";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import {
    type CapturingTransport,
    flushTestLogger,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * `writeJobExceptionReport()` turns a handler's `ExceptionReport` into
 * the job channel's one log entry: on the `Queue` channel, at the
 * report's level, naming the job and its attempt — by the name the
 * kernel read from metadata, never a class's `.name` — and never
 * carrying the payload, which the context it reads does not hold.
 */

let capturedLogs: { readonly transport: CapturingTransport; readonly restore: () => void };

beforeEach(() =>
{
    capturedLogs = installCapturingLogger();
});

afterEach(() =>
{
    capturedLogs.restore();
});

function contextAt(attempt: number, maxAttempts: number): JobContext
{
    return TestJobContexts.of({
        attempt: attempt,
        maxAttempts: maxAttempts,
        queue: "receipts",
        connection: "database",
        previousErrorMessage: "the attempt before failed",
    });
}

async function capturedRecords(): Promise<readonly LogRecord[]>
{
    await flushTestLogger();

    return capturedLogs.transport.records();
}

describe("writeJobExceptionReport", () =>
{
    test("an error report becomes one error entry on the Queue channel, with the job, its id and its attempt", async () =>
    {
        writeJobExceptionReport(ExceptionReport.error("mailer unreachable", { error: "mailer unreachable" }), contextAt(3, 3));

        const records = await capturedRecords();

        expect(records).toHaveLength(1);
        expect(records[0]?.channel).toBe("Queue");
        expect(records[0]?.level).toBe(LogLevel.ERROR);
        expect(records[0]?.message).toBe("mailer unreachable");
        expect(records[0]?.context).toEqual({
            job: "SendReceiptJob",
            jobId: "019a7c1e-0000-7000-8000-000000000001",
            attempt: 3,
            maxAttempts: 3,
            error: "mailer unreachable",
        });
    });

    test("a warn report is written at warn, and an info report at info", async () =>
    {
        writeJobExceptionReport(ExceptionReport.warn("retrying"), contextAt(1, 3));
        writeJobExceptionReport(ExceptionReport.info("noted"), contextAt(2, 3));

        const records = await capturedRecords();

        expect(records.map((record) => [record.channel, record.level, record.message])).toEqual([
            ["Queue", LogLevel.WARN, "retrying"],
            ["Queue", LogLevel.INFO, "noted"],
        ]);
    });

    test("a suppressed report writes nothing, the handler's explicit opt-out", async () =>
    {
        writeJobExceptionReport(ExceptionReport.suppress(), contextAt(1, 3));

        expect(await capturedRecords()).toEqual([]);
    });

    test("the entry names the job by the context's job name, which the kernel reads from metadata rather than a class", async () =>
    {
        const context = TestJobContexts.of({
            jobName: "PruneFinishedJobsJob",
            jobId: "019a7c1e-0000-7000-8000-000000000002",
            maxAttempts: 1,
            queue: "voltis",
            connection: "database",
        });

        writeJobExceptionReport(ExceptionReport.error("prune failed"), context);

        const records = await capturedRecords();

        expect(records[0]?.context).toEqual({
            job: "PruneFinishedJobsJob",
            jobId: "019a7c1e-0000-7000-8000-000000000002",
            attempt: 1,
            maxAttempts: 1,
        });
    });

    test("the entry carries the job's identity and the report's own context only — not the queue, the connection or the previous error", async () =>
    {
        // Nothing beyond the four job fields is added, so whatever a
        // handler leaves out of its report stays out of the log.
        writeJobExceptionReport(ExceptionReport.error("mailer unreachable", { orderId: "order-77" }), contextAt(2, 3));

        const records = await capturedRecords();

        expect(Object.keys(records[0]?.context ?? {}).toSorted()).toEqual(["attempt", "job", "jobId", "maxAttempts", "orderId"]);
    });
});
