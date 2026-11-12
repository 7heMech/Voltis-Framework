import { describe, expect, test } from "bun:test";

import { JobContext } from "@voltis/modules/Job/JobContext";
import { TestJobContexts } from "@voltis/modules/Testing/Internal/Job/TestJobContexts";

/**
 * The job contexts the queue and job suites build without a kernel. A
 * suite asserting on a log entry or a frame reads these fields back, so a
 * default that drifted would change what every such case pins.
 */
describe("TestJobContexts", () =>
{
    test("of() is the first of three attempts at SendReceiptJob, on the sync connection's default queue, with a live signal", () =>
    {
        const context = TestJobContexts.of();

        expect(context).toBeInstanceOf(JobContext);
        expect([context.jobName, context.attempt, context.maxAttempts]).toEqual(["SendReceiptJob", 1, 3]);
        expect([context.queue, context.connection]).toEqual(["default", "sync"]);
        expect(context.queuedAt.equals(TestJobContexts.QUEUED_AT)).toBe(true);
        expect(context.signal.aborted).toBe(false);
        expect(context.previousErrorMessage).toBeNull();
    });

    test("of() takes every field a test names over its defaults, and each call has a signal of its own", () =>
    {
        const stopped = new AbortController();

        stopped.abort();

        const context = TestJobContexts.of({ jobName: "PruneReportsJob", attempt: 3, connection: "database", signal: stopped.signal });

        expect([context.jobName, context.attempt, context.connection]).toEqual(["PruneReportsJob", 3, "database"]);
        expect(context.signal.aborted).toBe(true);
        expect(TestJobContexts.of().signal).not.toBe(TestJobContexts.of().signal);
    });

    test("logContextOf() names the context's job, attempt, queue and connection, and the worker given, or the default one", () =>
    {
        const context = TestJobContexts.of({ jobName: "PruneReportsJob", attempt: 2, queue: "reports", connection: "database" });
        const expectedFields = {
            job: "PruneReportsJob",
            jobId: context.jobId,
            attempt: 2,
            maxAttempts: 3,
            queue: "reports",
            connection: "database",
        };

        expect(TestJobContexts.logContextOf(context)).toEqual({ ...expectedFields, worker: TestJobContexts.WORKER_ID });
        expect(TestJobContexts.logContextOf(context, "other-host:2:0197c0a7e002")).toEqual({ ...expectedFields, worker: "other-host:2:0197c0a7e002" });
        expect(TestJobContexts.logContextOf(context, null)).toEqual({ ...expectedFields, worker: null });
    });
});
