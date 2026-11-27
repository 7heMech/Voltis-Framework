import { describe, expect, test } from "bun:test";

import { JobTimedOutError } from "@voltis/modules/Job/Errors/JobTimedOutError";
import { JobWorkerLostError } from "@voltis/modules/Job/Errors/JobWorkerLostError";
import type { WorkerLossReason } from "@voltis/modules/Job/Types/WorkerLossReason";
import { MailFailureReason } from "@voltis/modules/Mail/Enums/MailFailureReason";
import { MailContentProblem } from "@voltis/modules/Mail/Enums/MailContentProblem";
import { MailContentError } from "@voltis/modules/Mail/Errors/MailContentError";
import { MailRejectedError } from "@voltis/modules/Mail/Errors/MailRejectedError";
import { MailTransportError } from "@voltis/modules/Mail/Errors/MailTransportError";
import { MailHistory } from "@voltis/modules/Mail/History/MailHistory";
import { MailOutcomeReporter } from "@voltis/modules/Mail/Internal/MailOutcomeReporter";
import { MailSettings } from "@voltis/modules/Mail/MailSettings";
import type { MailOutcome } from "@voltis/modules/Mail/Types/MailOutcome";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { MailEventRecording } from "@voltis/modules/Testing/Internal/Mail/MailEventRecording";

/**
 * How a failed mail's reason is read, and what of the failure its event
 * carries. The reason decides what an application does next: a mail the
 * server refused is not worth sending again as it is, one that could not
 * be handed over may succeed later, and one whose worker was lost, or
 * whose attempt passed its timeout, while sending may have arrived. It is read from the failure's `code`, never
 * its class, so a failure made by another copy of the framework reads
 * the same.
 */

const OUTCOME: MailOutcome = {
    messageId: "<5f0c1c2e-1111-4222-8333-444455556666@example.test>",
    mailerName: "smtp",
    mailClassName: "WelcomeMail",
    recipients: { to: [{ address: "ada@example.test", name: null }], cc: [], bcc: [] },
    subject: null,
    sender: null,
    attempts: 1,
};

/** The error message the `MailFailedEvent` carries when a mail is reported failed with `failure`, the history off. */
async function errorMessageReportedFor(failure: unknown): Promise<string>
{
    const recording = MailEventRecording.create();
    const settings = MailSettings.fromConfig({ default: "smtp", mailers: { smtp: { driver: "smtp", host: "smtp.example.test" } } }, null);
    const reporter = new MailOutcomeReporter(recording.frameworkEvents, new MailHistory(createTestServiceContainer(), settings));

    await reporter.reportFailed(OUTCOME, failure);

    const [failedEvent] = recording.failedEvents();

    if (failedEvent === undefined || recording.failedEvents().length !== 1)
    {
        throw new Error(`Expected one MailFailedEvent, and ${recording.failedEvents().length} were dispatched.`);
    }

    return failedEvent.errorMessage;
}

describe("MailOutcomeReporter.reasonOf — the module's own errors", () =>
{
    test("a refusal by the mail server is rejected, whether the server said it is final or temporary", () =>
    {
        expect(MailOutcomeReporter.reasonOf(new MailRejectedError("smtp", ["ada@example.test"], 550, true, "no such mailbox")))
            .toBe(MailFailureReason.Rejected);
        expect(MailOutcomeReporter.reasonOf(new MailRejectedError("smtp", ["ada@example.test"], 451, false, "try again later")))
            .toBe(MailFailureReason.Rejected);
    });

    test("a mail that could not be handed to the server is transport, with or without the library's code", () =>
    {
        expect(MailOutcomeReporter.reasonOf(new MailTransportError("smtp", "ECONNECTION", "connection refused")))
            .toBe(MailFailureReason.Transport);
        expect(MailOutcomeReporter.reasonOf(new MailTransportError("smtp", null, "it could not be reached")))
            .toBe(MailFailureReason.Transport);
    });

    test("any other error of the module, such as a mail with no body, is error", () =>
    {
        expect(MailOutcomeReporter.reasonOf(new MailContentError(MailContentProblem.NoBody, "The mail 'WelcomeMail'", "it has no body.")))
            .toBe(MailFailureReason.Error);
    });
});

describe("MailOutcomeReporter.reasonOf — a worker lost while a queued mail was being sent", () =>
{
    test.each<[WorkerLossReason]>([
        ["attempts-used"],
        ["lease-lost"],
        ["run-once-started"],
    ])("a loss of kind %s came after the attempt started, so the mail may have arrived: outcome-unknown", (lossReason) =>
    {
        expect(MailOutcomeReporter.reasonOf(new JobWorkerLostError("DeliverQueuedMailJob", lossReason)))
            .toBe(MailFailureReason.OutcomeUnknown);
    });

    test("a job that ran once and was reclaimed too often never started, so nothing was sent: error", () =>
    {
        expect(MailOutcomeReporter.reasonOf(new JobWorkerLostError("DeliverQueuedMailOnceJob", "run-once-reclaims-used")))
            .toBe(MailFailureReason.Error);
    });

    test.each([
        ["no reason", { code: "job-worker-lost" }],
        ["a reason the framework does not know", { code: "job-worker-lost", reason: "something-new" }],
        ["a reason that is not text", { code: "job-worker-lost", reason: 3 }],
    ])("a worker loss with %s is not taken as a mail that may have arrived: error", (_label, failure) =>
    {
        expect(MailOutcomeReporter.reasonOf(failure)).toBe(MailFailureReason.Error);
    });
});

describe("MailOutcomeReporter.reasonOf — an attempt that passed its timeout", () =>
{
    // The attempt's code may still be running when its timeout ends it,
    // and the send may already have reached the server, so the mail may
    // have arrived even though the attempt failed.
    test("a queued mail's attempt that passed its timeout may have sent the mail: outcome-unknown", () =>
    {
        expect(MailOutcomeReporter.reasonOf(new JobTimedOutError("DeliverQueuedMailOnceJob", 30_000)))
            .toBe(MailFailureReason.OutcomeUnknown);
    });
});

describe("MailOutcomeReporter.reasonOf — failures read by their code alone", () =>
{
    test("a failure made by another copy of the framework reads by its code, though it is no instance of this copy's classes", () =>
    {
        expect(MailOutcomeReporter.reasonOf({ code: "mail-rejected" })).toBe(MailFailureReason.Rejected);
        expect(MailOutcomeReporter.reasonOf({ code: "mail-transport" })).toBe(MailFailureReason.Transport);
        expect(MailOutcomeReporter.reasonOf({ code: "job-worker-lost", reason: "lease-lost" })).toBe(MailFailureReason.OutcomeUnknown);
        expect(MailOutcomeReporter.reasonOf({ code: "job-timed-out", timeoutMs: 30_000 })).toBe(MailFailureReason.OutcomeUnknown);
    });

    test.each([
        ["an error with no code", new Error("plain")],
        ["an error whose code is another module's", Object.assign(new Error("refused"), { code: "ECONNREFUSED" })],
        ["an error whose code is not text", Object.assign(new Error("odd"), { code: 550 })],
        ["a code in another case", { code: "MAIL-REJECTED" }],
        ["thrown text", "mail-rejected"],
        ["a thrown number", 550],
        ["null", null],
        ["undefined", undefined],
        ["a thrown array", ["mail-rejected"]],
    ])("%s is error", (_label, failure) =>
    {
        expect(MailOutcomeReporter.reasonOf(failure)).toBe(MailFailureReason.Error);
    });
});

describe("MailOutcomeReporter — the failure's message a MailFailedEvent carries", () =>
{
    test("an error's own message is carried", async () =>
    {
        expect(await errorMessageReportedFor(new Error("the server went away"))).toBe("the server went away");
    });

    test("a message on several lines is carried on one: each run of line breaks and control characters becomes one space", async () =>
    {
        const failure = new Error("  first line\r\n\r\nsecond line\x00\x1Bthird\u2028fourth  ");

        expect(await errorMessageReportedFor(failure)).toBe("first line second line third fourth");
    });

    test("a message longer than 500 characters is cut to 500", async () =>
    {
        const carried = await errorMessageReportedFor(new Error("m".repeat(501)));

        expect(carried).toBe("m".repeat(500));
    });

    // Regression: the cut counted UTF-16 code units and could land between
    // the two units of an emoji, leaving text no UTF-8 encoder can write
    // unchanged in the event and in the history's error column.
    test("a message whose 500th and 501st code units are one emoji is cut before the emoji, so what is carried is well-formed", async () =>
    {
        const carried = await errorMessageReportedFor(new Error(`${"m".repeat(499)}\u{1F642} and more`));

        expect(carried).toBe("m".repeat(499));
        expect(carried.isWellFormed()).toBe(true);
    });

    test("a message of exactly 500 characters is carried whole", async () =>
    {
        expect(await errorMessageReportedFor(new Error("m".repeat(500)))).toBe("m".repeat(500));
    });

    test.each([
        ["thrown text", "a thrown string", "a thrown string"],
        ["a thrown number", 550, "550"],
        ["null", null, "null"],
        ["undefined", undefined, "undefined"],
    ])("%s is carried as its text", async (_label, failure, expectedMessage) =>
    {
        expect(await errorMessageReportedFor(failure)).toBe(expectedMessage);
    });

    test("the module's own refusal is carried in its own words, with the server's reply code", async () =>
    {
        const refusal = new MailRejectedError("smtp", ["ada@example.test"], 550, true, "No such user here");

        expect(await errorMessageReportedFor(refusal)).toBe("The mail server of the mailer 'smtp' refused a mail (550): No such user here");
    });

    // The job runtime's own message says only that the job ran out of
    // time, which does not tell whoever reads the mail history why the
    // mail is recorded as outcome-unknown rather than failed.
    test("an attempt that passed its timeout is carried as the module's own message, which says whether the mail was sent is not known, and why", async () =>
    {
        const carried = await errorMessageReportedFor(new JobTimedOutError("DeliverQueuedMailOnceJob", 30_000));

        expect(carried).toBe(
            "Whether the mail was sent is not known: the attempt sending it passed its timeout of 30000ms before it " +
            "finished, and the mail server may already have taken the mail."
        );
    });

    test.each([
        ["no timeout", { code: "job-timed-out" }],
        ["a timeout that is not a number", { code: "job-timed-out", timeoutMs: "30000" }],
        ["a timeout of zero", { code: "job-timed-out", timeoutMs: 0 }],
        ["a negative timeout", { code: "job-timed-out", timeoutMs: -1 }],
        ["a timeout that is not a whole number", { code: "job-timed-out", timeoutMs: 1.5 }],
        ["a timeout beyond the safe integers", { code: "job-timed-out", timeoutMs: 1e21 }],
        ["a timeout of NaN", { code: "job-timed-out", timeoutMs: Number.NaN }],
    ])("a timed-out attempt made by another copy of the framework with %s is carried without a figure for the timeout", async (_label, failure) =>
    {
        expect(await errorMessageReportedFor(failure)).toBe(
            "Whether the mail was sent is not known: the attempt sending it passed its timeout before it finished, " +
            "and the mail server may already have taken the mail."
        );
    });
});
