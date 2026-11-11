import { describe, expect, test } from "bun:test";

import { Instant } from "@voltis/modules/DateTime/Instant";
import { DefaultJobExceptionHandler } from "@voltis/modules/Job/ExceptionHandling/DefaultJobExceptionHandler";
import { JobContext } from "@voltis/modules/Job/JobContext";

/**
 * The job channel's floor, which runs last and always decides: it
 * retries while attempts remain and fails the job on the last one. A
 * failure that may yet succeed reports at warn, the last at error, so an
 * alert on errors fires once per job that will not run again, not once
 * per attempt.
 */

function contextAt(attempt: number, maxAttempts: number): JobContext
{
    return new JobContext({
        jobName: "SendReceiptJob",
        jobId: "019a7c1e-0000-7000-8000-000000000001",
        attempt: attempt,
        maxAttempts: maxAttempts,
        queue: "default",
        connection: "database",
        queuedAt: Instant.fromIso("2026-11-10T09:00:00.000Z"),
        signal: new AbortController().signal,
        previousErrorMessage: null,
    });
}

describe("DefaultJobExceptionHandler.render — the decision", () =>
{
    test("while attempts remain it retries, leaving the wait to the job's backoff", () =>
    {
        const handler = new DefaultJobExceptionHandler();

        for (const [attempt, maxAttempts] of [[1, 2], [1, 5], [4, 5]] as const)
        {
            const outcome = handler.render(new Error("mailer unreachable"), contextAt(attempt, maxAttempts));

            expect(outcome.kind).toBe("retry");
            expect(outcome.retryAfter).toBeNull();
        }
    });

    test("on the last attempt it fails the job", () =>
    {
        const handler = new DefaultJobExceptionHandler();

        for (const [attempt, maxAttempts] of [[1, 1], [2, 2], [5, 5]] as const)
        {
            expect(handler.render(new Error("mailer unreachable"), contextAt(attempt, maxAttempts)).kind).toBe("fail");
        }
    });

    test("an attempt past the last, as a reclaim after a crash can count, fails rather than retrying for ever", () =>
    {
        // Attempts count at reservation, so a crashed attempt is counted
        // even though it never reached the chain.
        const handler = new DefaultJobExceptionHandler();

        expect(handler.render(new Error("mailer unreachable"), contextAt(3, 2)).kind).toBe("fail");
    });

    test("counts that are not numbers fail the job rather than retrying it, so a corrupt count can never loop", () =>
    {
        const handler = new DefaultJobExceptionHandler();

        for (const [attempt, maxAttempts] of [[Number.NaN, 3], [1, Number.NaN], [1, 0], [1, -1]] as const)
        {
            expect(handler.render(new Error("mailer unreachable"), contextAt(attempt, maxAttempts)).kind).toBe("fail");
            expect(handler.report(new Error("mailer unreachable"), contextAt(attempt, maxAttempts)).level).toBe("error");
        }
    });

    test("whatever was thrown, the decision reads only the attempt counts", () =>
    {
        const handler = new DefaultJobExceptionHandler();

        for (const thrown of ["a string", 42, null, undefined, Object.create(null), new TypeError("bad")])
        {
            expect(handler.render(thrown, contextAt(1, 3)).kind).toBe("retry");
            expect(handler.render(thrown, contextAt(3, 3)).kind).toBe("fail");
        }
    });
});

describe("DefaultJobExceptionHandler.report — the one entry the floor writes", () =>
{
    test("a failure that will be retried reports at warn, since the job may yet succeed", () =>
    {
        const report = new DefaultJobExceptionHandler().report(new Error("mailer unreachable"), contextAt(1, 3));

        expect(report.isSuppressed).toBe(false);
        expect(report.level).toBe("warn");
        expect(report.message).toBe("mailer unreachable");
    });

    test("the last attempt's failure reports at error, and so does one past the last", () =>
    {
        const handler = new DefaultJobExceptionHandler();

        expect(handler.report(new Error("mailer unreachable"), contextAt(3, 3)).level).toBe("error");
        expect(handler.report(new Error("mailer unreachable"), contextAt(1, 1)).level).toBe("error");
        expect(handler.report(new Error("mailer unreachable"), contextAt(4, 3)).level).toBe("error");
    });

    test("an Error's message and stack go in the entry's context", () =>
    {
        const failure = new Error("mailer unreachable");
        const report = new DefaultJobExceptionHandler().report(failure, contextAt(3, 3));

        expect(report.context).toEqual({ error: "mailer unreachable", stack: failure.stack });
    });

    test("an Error with no stack reports its message alone, with no stack key standing for a missing one", () =>
    {
        const failure = new Error("mailer unreachable");

        Reflect.deleteProperty(failure, "stack");

        const report = new DefaultJobExceptionHandler().report(failure, contextAt(3, 3));

        expect(report.context).toEqual({ error: "mailer unreachable" });
        expect(Object.hasOwn(report.context, "stack")).toBe(false);
    });

    test("a thrown value that is not an Error reports its text, with no stack", () =>
    {
        const handler = new DefaultJobExceptionHandler();

        for (const [thrown, expectedText] of [
            ["quota exceeded", "quota exceeded"],
            [42, "42"],
            [null, "null"],
            [undefined, "undefined"],
            [{ code: "E_QUOTA" }, "[object Object]"],
        ] as const)
        {
            const report = handler.report(thrown, contextAt(1, 2));

            expect(report.message).toBe(expectedText);
            expect(report.context).toEqual({ error: expectedText });
        }
    });

    test("an Error's message is reported as it is, emoji and an empty message included", () =>
    {
        const handler = new DefaultJobExceptionHandler();

        expect(handler.report(new Error("receipt for \u{1F9FE} order failed"), contextAt(1, 2)).message)
            .toBe("receipt for \u{1F9FE} order failed");
        expect(handler.report(new Error(""), contextAt(1, 2)).message).toBe("");
    });
});
