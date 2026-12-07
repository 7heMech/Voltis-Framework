import { describe, expect, test } from "bun:test";
import { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import { AuthMailSendOutcome } from "@voltis/modules/Auth/Enums/AuthMailSendOutcome";
import { AuthMailNotSentError } from "@voltis/modules/Auth/Errors/AuthMailNotSentError";
import { AuthMailRequestError } from "@voltis/modules/Auth/Errors/AuthMailRequestError";
import { SendAuthMailJob } from "@voltis/modules/Auth/FrameworkJobs/SendAuthMailJob";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import type { JobAttemptResult } from "@voltis/modules/Job/Types/JobAttemptResult";
import type { JobPayloadValue } from "@voltis/modules/Job/Types/JobPayloadValue";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import { AuthMailReading } from "@voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { JobKernelHarness } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import { recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The framework's own job that sends a queued auth email, run as a
 * queue worker runs it: through the job kernel, by the key it is
 * registered under, with a payload as the queue's table hands it back.
 *
 * Its row is stored outside the process, so these cases pin that a row
 * altered to anything the framework does not queue fails the attempt
 * and is never acted on, that nothing planted in a row reaches the
 * email, that the worker makes the link or code itself, that a send
 * which does not happen is logged with its reason and no address, and
 * that the job runs once, so an auth email is never sent twice.
 */

/** The key the job is registered under, which a queued row names it by. */
const JOB_KEY = "voltis#SendAuthMailJob";

const CODES_TABLE = "email_verification_codes";

/** A token a row could be altered to carry, in the shape a link's token has. */
const PLANTED_TOKEN = "QEwKd6HsWsy5E5SknoXGWeHtmgcFyr5lbnexVTyz9jI";

/**
 * A wiring whose fake database holds Ada with `heldUser` over the
 * defaults, unless `heldUser` is `null`, whose logger writes debug
 * records too, where the job says why it sent nothing.
 */
async function wiringWithAda(heldUser: Parameters<typeof TestUsersTable.heldRow>[0] | null = {}): Promise<AuthTestWiring>
{
    const wiring = await AuthTestWiring.create(heldUser === null ? {} : { heldUsers: [TestUsersTable.heldRow(heldUser)] });

    getGlobalLogger().setLevel(LogLevel.DEBUG);

    return wiring;
}

/**
 * Runs one attempt at the job with `storedPayload`, the payload as the
 * queue's table hands it back, as a worker runs a job that runs once:
 * its one attempt is its last.
 */
async function runJobWith(wiring: AuthTestWiring, storedPayload: JobPayloadValue): Promise<JobAttemptResult>
{
    const kernel = JobKernelHarness.kernelOver(wiring.container, { frameworkJobs: await wiring.container.resolve(FrameworkJobRegistry) });

    return await kernel.runAttempt(JobKernelHarness.attemptAt(JOB_KEY, { kind: "framework", payload: storedPayload, maxAttempts: 1 }));
}

/** The Auth channel's debug records, once the logger has written them. */
async function authDebugRecords(wiring: AuthTestWiring): Promise<readonly LogRecord[]>
{
    return (await recordsCapturedOnChannel(wiring.log, "Auth")).filter((record) => record.levelName === "DEBUG");
}

AuthTestWiring.installIsolation();

describe("SendAuthMailJob — how it is run", () =>
{
    test("runs once, so an auth email is never sent twice: a failed attempt is not tried again, and the person asks for another email", () =>
    {
        expect(SendAuthMailJob.runOnce).toBe(true);
    });

    test("is named by a display name a minified build keeps", () =>
    {
        expect(SendAuthMailJob.displayName).toBe("SendAuthMailJob");
    });
});

describe("SendAuthMailJob — a row the framework queued", () =>
{
    test("the worker makes the link itself and sends it, so the token exists in the email and nowhere in the row", async () =>
    {
        const wiring = await wiringWithAda();
        const storedPayload = { kind: AuthMailKind.PasswordReset, userId: 1 };

        const result = await runJobWith(wiring, storedPayload);

        JobKernelHarness.requireOutcome(result, "finished");

        const resetMail = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, "ada@example.test");

        expect(resetMail.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(JSON.stringify(storedPayload)).not.toContain(resetMail.token ?? "a token");
    });

    test("keys planted in a row never reach the email: the link carries the token the worker made, not one the row held", async () =>
    {
        const wiring = await wiringWithAda();

        JobKernelHarness.requireOutcome(await runJobWith(wiring, {
            kind: AuthMailKind.PasswordReset,
            userId: 1,
            token: PLANTED_TOKEN,
            resetUrl: `https://evil.test/reset-password?token=${PLANTED_TOKEN}`,
        }), "finished");

        const resetMail = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, "ada@example.test");

        expect(resetMail.token).not.toBe(PLANTED_TOKEN);
        expect(resetMail.link).toStartWith(`${AuthTestWiring.APPLICATION_URL}/reset-password?token=`);
    });
});

describe("SendAuthMailJob — a row altered in the queue's table is never acted on", () =>
{
    test.each([
        ["its kind changed to an email auth never sends", { kind: "account-deleted", userId: 1 }, "kind"],
        ["its user id changed to a value the key cannot hold", { kind: AuthMailKind.PasswordReset, userId: "1 or 1=1" }, "userId"],
        ["its payload replaced with text", "password-reset", "payload"],
        ["its payload replaced with an array", [AuthMailKind.PasswordReset, 1], "payload"],
        ["its payload emptied", null, "payload"],
        [
            "the address a notice goes to changed to one no user can have",
            { kind: AuthMailKind.EmailChangeNotice, userId: 1, previousEmail: "not an address", newEmail: "ada@new.example.test", changedAtMs: 0 },
            "previousEmail",
        ],
        [
            "the time of a notice's change changed to one before the epoch",
            { kind: AuthMailKind.EmailChangeNotice, userId: 1, previousEmail: "ada@example.test", newEmail: "ada@new.example.test", changedAtMs: -5 },
            "changedAtMs",
        ],
    ] as const)("a row with %s fails the attempt with AuthMailRequestError naming that field, and nothing is read or sent", async (_description, storedPayload, expectedField) =>
    {
        const wiring = await wiringWithAda();

        const result = await runJobWith(wiring, storedPayload);

        expect(JobKernelHarness.errorOf(result, AuthMailRequestError).field).toBe(expectedField);
        expect(wiring.database.statements()).toEqual([]);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test("a row holding an own __proto__ key is refused before the job is built, so nothing is read or sent", async () =>
    {
        const wiring = await wiringWithAda();
        const storedPayload: JobPayloadValue = JSON.parse('{"kind":"password-reset","userId":1,"__proto__":{"userId":2}}') as JobPayloadValue;

        const result = await runJobWith(wiring, storedPayload);

        expect(result.outcome).toBe("failed");
        expect(wiring.database.statements()).toEqual([]);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });
});

describe("SendAuthMailJob — what it does with the sender's answer", () =>
{
    test("a change of address that no longer waits for its code sends nothing, finishes, and is logged at debug level with the reason and no address", async () =>
    {
        const wiring = await wiringWithAda();

        const result = await runJobWith(wiring, { kind: AuthMailKind.EmailChangeCode, userId: 1 });

        JobKernelHarness.requireOutcome(result, "finished");
        expect(wiring.mailDriver.sentMails).toEqual([]);
        expect((await authDebugRecords(wiring)).map((record) => record.context)).toEqual([
            { mailKind: AuthMailKind.EmailChangeCode, userId: 1, reason: AuthMailSendOutcome.NoChangeWaiting },
        ]);
    });

    test("a user who is gone by the time the worker runs is sent nothing, and the job finishes", async () =>
    {
        const wiring = await wiringWithAda(null);

        JobKernelHarness.requireOutcome(await runJobWith(wiring, { kind: AuthMailKind.MagicLink, userId: 1 }), "finished");

        expect(wiring.mailDriver.sentMails).toEqual([]);
        expect((await authDebugRecords(wiring)).map((record) => record.context["reason"])).toEqual([AuthMailSendOutcome.UserGone]);
    });

    test("a send the mail server refuses fails the job's one attempt with AuthMailNotSentError, so it ends among the failed jobs", async () =>
    {
        const wiring = await wiringWithAda();

        wiring.mailDriver.refuseRecipient("ada@example.test");

        const result = await runJobWith(wiring, { kind: AuthMailKind.PasswordReset, userId: 1 });

        expect(JobKernelHarness.errorOf(result, AuthMailNotSentError).mailKind).toBe(AuthMailKind.PasswordReset);
        expect(result.outcome).toBe("failed");
    });

    test("a change of address whose code a worker could not send stays waiting, kept as one whose code could not be sent", async () =>
    {
        const wiring = await wiringWithAda();

        wiring.database.reshapeAnswerToNextStatementContaining(`update "${CODES_TABLE}" set "code_hash"`, () => ({
            rows: [{ c0: "the-change-row", c1: "ada@new.example.test", c2: TestUsersTable.STORED_AT.plus({ minutes: 15 }) }],
            affectedCount: 1,
            columnNames: ["c0", "c1", "c2"],
        }));
        wiring.mailDriver.refuseRecipient("ada@new.example.test");

        const result = await runJobWith(wiring, { kind: AuthMailKind.EmailChangeCode, userId: 1 });
        const failureRecords = wiring.database.statements().filter((statement) => statement.text.includes('"send_failed_at" = now()'));

        expect(JobKernelHarness.errorOf(result, AuthMailNotSentError).message).toContain("is kept as one whose code could not be sent");
        expect(failureRecords.map((statement) => statement.parameters)).toEqual([[null, null, "the-change-row"]]);
    });
});
