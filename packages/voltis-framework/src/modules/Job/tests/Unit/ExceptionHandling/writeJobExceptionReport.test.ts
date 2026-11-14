import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import { writeJobExceptionReport } from "@voltis/modules/Job/ExceptionHandling/writeJobExceptionReport";
import type { JobAttemptLogContext } from "@voltis/modules/Job/Types/JobAttemptLogContext";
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
 * kernel read from metadata, never a class's `.name` — its queue and
 * connection, and the worker running it, and never carrying the payload,
 * which the context it reads does not hold.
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

function contextAt(attempt: number, maxAttempts: number): JobAttemptLogContext
{
    return TestJobContexts.logContextOf(TestJobContexts.of({
        attempt: attempt,
        maxAttempts: maxAttempts,
        queue: "receipts",
        connection: "database",
        previousErrorMessage: "the attempt before failed",
    }));
}

async function capturedRecords(): Promise<readonly LogRecord[]>
{
    await flushTestLogger();

    return capturedLogs.transport.records();
}

describe("writeJobExceptionReport", () =>
{
    test("an error report becomes one error entry on the Queue channel, with the job, its id, its attempt, its queue, connection and worker", async () =>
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
            queue: "receipts",
            connection: "database",
            worker: TestJobContexts.WORKER_ID,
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

        writeJobExceptionReport(ExceptionReport.error("prune failed"), TestJobContexts.logContextOf(context));

        const records = await capturedRecords();

        expect(records[0]?.context).toEqual({
            job: "PruneFinishedJobsJob",
            jobId: "019a7c1e-0000-7000-8000-000000000002",
            attempt: 1,
            maxAttempts: 1,
            queue: "voltis",
            connection: "database",
            worker: TestJobContexts.WORKER_ID,
        });
    });

    test("the entry carries the attempt's fields and the report's own context only — not the previous error", async () =>
    {
        // Nothing beyond the attempt's fields is added, so whatever a
        // handler leaves out of its report stays out of the log.
        writeJobExceptionReport(ExceptionReport.error("mailer unreachable", { orderId: "order-77" }), contextAt(2, 3));

        const records = await capturedRecords();

        expect(Object.keys(records[0]?.context ?? {}).toSorted()).toEqual([
            "attempt",
            "connection",
            "job",
            "jobId",
            "maxAttempts",
            "orderId",
            "queue",
            "worker",
        ]);
    });

    test("an attempt no worker runs, as under the sync driver, names its worker as null rather than leave the field out", async () =>
    {
        writeJobExceptionReport(ExceptionReport.warn("retrying"), TestJobContexts.logContextOf(TestJobContexts.of(), null));

        const records = await capturedRecords();

        expect(records[0]?.context["worker"]).toBeNull();
        expect(Object.hasOwn(records[0]?.context ?? {}, "worker")).toBe(true);
    });
});
