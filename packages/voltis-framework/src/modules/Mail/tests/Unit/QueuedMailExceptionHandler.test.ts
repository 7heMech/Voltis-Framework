import { describe, expect, test } from "bun:test";

import { JobOutcome } from "#voltis/modules/Job/JobOutcome";
import { QueuedMailExceptionHandler } from "#voltis/modules/Mail/FrameworkJobs/QueuedMailExceptionHandler";
import { MailRejectedError } from "#voltis/modules/Mail/Errors/MailRejectedError";
import { MailTransportError } from "#voltis/modules/Mail/Errors/MailTransportError";
import { TestJobContexts } from "#voltis/modules/Testing/Internal/Job/TestJobContexts";

/**
 * What happens to a queued mail whose attempt failed. A refusal the mail
 * server said is final fails the mail at once, whatever attempts it has
 * left; every other failure, a temporary refusal among them, is passed
 * to the next layer, which retries while the mail has attempts.
 *
 * Regression: every refusal was failed at once, a temporary one
 * included, so a queued mail sent through a server that greylists (which
 * refuses a sender's first try with 451 and accepts its retry) was never
 * delivered, whatever attempts it asked for.
 */

/** A refusal of one recipient with `responseCode`, permanent or not as its code says. */
function refusal(responseCode: number, isPermanent: boolean): MailRejectedError
{
    return new MailRejectedError("smtp", ["ada@example.test"], responseCode, isPermanent, "the server's own words");
}

describe("QueuedMailExceptionHandler — which failures end a queued mail at once", () =>
{
    const handler = new QueuedMailExceptionHandler();

    test("a permanent refusal fails the mail, even on the first of three attempts", async () =>
    {
        expect(await handler.render(refusal(550, true))).toEqual(JobOutcome.fail());
    });

    test("a temporary refusal is passed on, so the next layer retries it while it has attempts", async () =>
    {
        expect(await handler.render(refusal(451, false))).toBeNull();
    });

    test("a failure to reach the server is passed on, so the next layer retries it while the mail has attempts", async () =>
    {
        expect(await handler.render(new MailTransportError("smtp", "ECONNECTION", "connection refused"))).toBeNull();
    });

    test("a failure that is not a refusal is passed on even when it carries isPermanent: true, since only the mail server's refusal is final", async () =>
    {
        const transportFailureSayingPermanent = Object.assign(
            new MailTransportError("smtp", "ECONNECTION", "connection refused"),
            { isPermanent: true }
        );
        const appErrorSayingPermanent = Object.assign(new Error("the template could not be found"), { isPermanent: true });

        expect(await handler.render(transportFailureSayingPermanent)).toBeNull();
        expect(await handler.render(appErrorSayingPermanent)).toBeNull();
    });

    test("a refusal made by another copy of the framework is judged by its fields: code and isPermanent", async () =>
    {
        const permanentFromElsewhere = Object.assign(new Error("refused"), { code: "mail-rejected", isPermanent: true });
        const temporaryFromElsewhere = Object.assign(new Error("refused"), { code: "mail-rejected", isPermanent: false });

        expect(await handler.render(permanentFromElsewhere)).toEqual(JobOutcome.fail());
        expect(await handler.render(temporaryFromElsewhere)).toBeNull();
    });

    test("a refusal whose isPermanent is not true is not taken as permanent, so a mail is never failed on a field it lacks", async () =>
    {
        const withoutTheField = Object.assign(new Error("refused"), { code: "mail-rejected" });

        expect(await handler.render(withoutTheField)).toBeNull();
    });
});

describe("QueuedMailExceptionHandler — what a failed attempt logs", () =>
{
    const handler = new QueuedMailExceptionHandler();
    const firstOfThree = TestJobContexts.of({ jobName: "DeliverQueuedMailJob", attempt: 1, maxAttempts: 3 });

    test("a permanent refusal is logged as an error that says the mail will not be retried, because the server refused it permanently", () =>
    {
        const report = handler.report(refusal(550, true), firstOfThree);

        expect(report.level).toBe("error");
        expect(report.message).toStartWith("Job 'DeliverQueuedMailJob' failed on attempt 1 of 3, and will not be retried, because the mail server refused the mail permanently:");
        expect(report.message).toContain("(550)");
    });

    test("a temporary refusal is logged in the default's words, a warning that the mail will be retried, naming the temporary refusal", () =>
    {
        const report = handler.report(refusal(451, false), firstOfThree);

        expect(report.level).toBe("warn");
        expect(report.message).toContain("will be retried");
        expect(report.message).toContain("refused a mail (451), and said the refusal is temporary");
    });

    test("a permanent refusal's report carries the refusal's message and its stack, as the default's reports do", () =>
    {
        const permanentRefusal = refusal(550, true);
        const report = handler.report(permanentRefusal, firstOfThree);

        expect(report.context).toEqual({ error: permanentRefusal.message, stack: permanentRefusal.stack });
        expect(report.isSuppressed).toBe(false);
    });

    test("a failure to reach the server is logged in the default's words: a warning while the mail has attempts, an error on its last", () =>
    {
        const transportFailure = new MailTransportError("smtp", "ECONNECTION", "connection refused");
        const lastOfThree = TestJobContexts.of({ jobName: "DeliverQueuedMailJob", attempt: 3, maxAttempts: 3 });
        const whileAttemptsRemain = handler.report(transportFailure, firstOfThree);
        const onTheLastAttempt = handler.report(transportFailure, lastOfThree);

        expect(whileAttemptsRemain.level).toBe("warn");
        expect(whileAttemptsRemain.message).toBe(
            `Job 'DeliverQueuedMailJob' failed on attempt 1 of 3, so it will be retried: ${transportFailure.message}`
        );
        expect(onTheLastAttempt.level).toBe("error");
        expect(onTheLastAttempt.message).toBe(
            `Job 'DeliverQueuedMailJob' failed on its last attempt, 3 of 3, so it will not be retried: ${transportFailure.message}`
        );
    });

    test("a temporary refusal on the mail's last attempt is logged as the default logs a last attempt, never as refused permanently", () =>
    {
        const onlyAttempt = TestJobContexts.of({ jobName: "DeliverQueuedMailOnceJob", attempt: 1, maxAttempts: 1 });
        const report = handler.report(refusal(451, false), onlyAttempt);

        expect(report.level).toBe("error");
        expect(report.message).toStartWith("Job 'DeliverQueuedMailOnceJob' failed on its last attempt, 1 of 1, so it will not be retried:");
        expect(report.message).not.toContain("permanently");
    });

    test("a thrown value that is not an error is passed on and logged in the default's words", async () =>
    {
        expect(await handler.render("a thrown string")).toBeNull();
        expect(await handler.render(null)).toBeNull();
        expect(handler.report("a thrown string", firstOfThree).message).toContain("so it will be retried: a thrown string");
    });
});
