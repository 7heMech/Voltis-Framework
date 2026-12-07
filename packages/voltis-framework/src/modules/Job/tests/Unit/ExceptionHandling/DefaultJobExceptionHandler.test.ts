import { describe, expect, test } from "bun:test";

import { DefaultJobExceptionHandler } from "@voltis/modules/Job/ExceptionHandling/DefaultJobExceptionHandler";
import { TestJobContexts } from "@voltis/modules/Testing/Internal/Job/TestJobContexts";
import type { JobContext } from "@voltis/modules/Job/JobContext";

/**
 * The job channel's floor, which runs last and always decides: it
 * retries while attempts remain and fails the job on the last one. A
 * failure that may yet succeed reports at warn, the last at error, so an
 * alert on errors fires once per job that will not run again, not once
 * per attempt.
 */

function contextAt(attempt: number, maxAttempts: number): JobContext
{
    return TestJobContexts.of({ attempt: attempt, maxAttempts: maxAttempts, connection: "database" });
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

/** How the floor's entry begins for a failure on the first of two attempts, which it retries. */
const RETRIED_ON_FIRST_OF_TWO = "Job 'SendReceiptJob' failed on attempt 1 of 2, so it will be retried";

describe("DefaultJobExceptionHandler.report — the one entry the floor writes", () =>
{
    test("a failure that will be retried reports at warn, since the job may yet succeed", () =>
    {
        const report = new DefaultJobExceptionHandler().report(new Error("mailer unreachable"), contextAt(1, 3));

        expect(report.isSuppressed).toBe(false);
        expect(report.level).toBe("warn");
        expect(report.message).toBe("Job 'SendReceiptJob' failed on attempt 1 of 3, so it will be retried: mailer unreachable");
    });

    test("the last attempt's failure reports at error, and so does one past the last", () =>
    {
        const handler = new DefaultJobExceptionHandler();

        expect(handler.report(new Error("mailer unreachable"), contextAt(3, 3)).level).toBe("error");
        expect(handler.report(new Error("mailer unreachable"), contextAt(1, 1)).level).toBe("error");
        expect(handler.report(new Error("mailer unreachable"), contextAt(4, 3)).level).toBe("error");
        expect(handler.report(new Error("mailer unreachable"), contextAt(3, 3)).message).toBe(
            "Job 'SendReceiptJob' failed on its last attempt, 3 of 3, so it will not be retried: mailer unreachable"
        );
    });

    test("the entry's context holds the thrown Error itself, so the log writes its stack, its own fields and its cause", () =>
    {
        const failure = Object.assign(new Error("mailer unreachable"), { code: "ECONNREFUSED" });
        const report = new DefaultJobExceptionHandler().report(failure, contextAt(3, 3));

        expect(report.context).toEqual({ error: failure });
        expect(report.context.error).toBe(failure);
    });

    test("a thrown value that is not an Error reports its text in the message, and the value itself in the context", () =>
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

            expect(report.message).toBe(`${RETRIED_ON_FIRST_OF_TWO}: ${expectedText}`);
            expect(report.context).toEqual({ error: thrown });
        }
    });

    test("an Error's message is reported as it is, emoji and an empty message included", () =>
    {
        const handler = new DefaultJobExceptionHandler();

        expect(handler.report(new Error("receipt for \u{1F9FE} order failed"), contextAt(1, 2)).message)
            .toBe(`${RETRIED_ON_FIRST_OF_TWO}: receipt for \u{1F9FE} order failed`);
        // An empty message is said to be empty, rather than leave the sentence ending on a colon.
        expect(handler.report(new Error(""), contextAt(1, 2)).message).toBe(`${RETRIED_ON_FIRST_OF_TWO}. Its error has no message.`);
        expect(handler.report(new Error(""), contextAt(2, 2)).message).toBe(
            "Job 'SendReceiptJob' failed on its last attempt, 2 of 2, so it will not be retried. Its error has no message."
        );
        expect((handler.report(new Error(""), contextAt(1, 2)).context.error as Error).message).toBe("");
    });
});
