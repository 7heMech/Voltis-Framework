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
});
