import { describe, expect, test } from "bun:test";
import { Auth } from "#voltis/modules/Auth/Auth";
import { EmailVerification } from "#voltis/modules/Auth/EmailVerification";
import { AuthMailKind } from "#voltis/modules/Auth/Enums/AuthMailKind";
import { AuthTransactionRefusal } from "#voltis/modules/Auth/Enums/AuthTransactionRefusal";
import { EmailChangeRequestOutcome } from "#voltis/modules/Auth/Enums/EmailChangeRequestOutcome";
import { FirstPasswordLinkOutcome } from "#voltis/modules/Auth/Enums/FirstPasswordLinkOutcome";
import { VerificationSendOutcome } from "#voltis/modules/Auth/Enums/VerificationSendOutcome";
import { AuthConfigInvalidError } from "#voltis/modules/Auth/Errors/AuthConfigInvalidError";
import { AuthInTransactionError } from "#voltis/modules/Auth/Errors/AuthInTransactionError";
import { AuthMailNotConfiguredError } from "#voltis/modules/Auth/Errors/AuthMailNotConfiguredError";
import { AuthMailNotSentError } from "#voltis/modules/Auth/Errors/AuthMailNotSentError";
import { EmailVerifiedEvent } from "#voltis/modules/Auth/Events/EmailVerifiedEvent";
import { PasswordResetRequestedEvent } from "#voltis/modules/Auth/Events/PasswordResetRequestedEvent";
import { SendAuthMailJob } from "#voltis/modules/Auth/FrameworkJobs/SendAuthMailJob";
import { MagicLinks } from "#voltis/modules/Auth/MagicLinks";
import { Passwords } from "#voltis/modules/Auth/Passwords";
import type { AuthUser } from "#voltis/modules/Auth/Types/AuthUser";
import type { RequestEmailChangeInput } from "#voltis/modules/Auth/Types/RequestEmailChangeInput";
import type { SendAuthMailRequest } from "#voltis/modules/Auth/Types/SendAuthMailRequest";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { RouteContext } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import type { LogRecord } from "#voltis/modules/Logging/LogRecord";
import { MailRejectedError } from "#voltis/modules/Mail/Errors/MailRejectedError";
import { AccountsMagicLinkMail } from "#voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsMagicLinkMail";
import { AccountsPasswordResetMail } from "#voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsPasswordResetMail";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthMailReading } from "#voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { AuthModuleBoot, AuthModuleQueue } from "#voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthStatementAnswers } from "#voltis/modules/Testing/Internal/Auth/AuthStatementAnswers";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { recordsCapturedOnChannel } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * Where a call that asks for an auth email hands it on, driven through
 * the facades an app calls: `Passwords.sendResetLink()` and
 * `sendFirstPasswordLink()`, `MagicLinks.send()` and
 * `EmailVerification.send()`, and for a change of address
 * `context.auth.requestEmailChange()` and `Auth.changeEmail()`, over the
 * fake database and the in-memory mail driver.
 *
 * With `auth.mail.queued` on, the email is one queued job holding the
 * kind and the user's id and nothing secret (the notice of a changed
 * address also both addresses and the time), and on a `sync` connection
 * that job runs inside the call. With it off, the email is sent inside
 * the call, which a database transaction refuses. Either way an email
 * that could not be sent is answered, never thrown: `send-failed` where
 * a call says what it did, and the one answer every address gets where
 * it must not say whether an address has an account. These cases pin
 * each path, what is checked before any address is looked up, what is
 * still thrown, and what is logged, with the user's id and never their
 * address.
 */

/** The auth config with each auth email queued as a job. */
const QUEUED_AUTH_CONFIG = { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, mail: { queued: true } };

/** A queue whose one connection is a database's, where every job is a row of the jobs table. */
const DATABASE_QUEUE_CONFIG = { default: "database", connections: { database: { driver: "database", connection: "primary" } } };

/** What the outbox logs when it sends an email inside the call and the mailer could not send it. */
const DIRECT_SEND_FAILURE_MESSAGE = "An auth email could not be sent from inside the call that asked for it";

/** What the outbox logs when it hands an email on for a call that answers the same for every address and the hand-over failed. */
const ONE_ANSWER_FAILURE_MESSAGE = "An auth email could not be made or queued";

/** Ada, id 1, whose address is verified, and Bea, id 2, whose address is not: neither has a password. */
const ADA = TestUsersTable.heldRow({ id: 1, email: "ada@example.test" });
const BEA = TestUsersTable.heldRow({ id: 2, email: "bea@example.test", emailVerifiedAt: null });

/** Cleo's password, which asking to change her address needs. */
const CLEO_PASSWORD = "correct horse battery staple";

/** The stamp the database gives Ada's row when a change of her address replaces it. */
const STAMP_AFTER_ADDRESS_CHANGE = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

/** A wiring whose fake database holds Ada and Bea. */
async function wiringWithAdaAndBea(options: AuthTestWiringOptions = {}): Promise<AuthTestWiring>
{
    return await AuthTestWiring.create({ heldUsers: [ADA, BEA], ...options });
}

/**
 * A wiring whose auth mail is queued on the real Queue module's `sync`
 * connection, whose job runtime the boot connected, so each job runs
 * inside the call that queues it.
 */
async function wiringOnSyncConnection(): Promise<AuthTestWiring>
{
    return await wiringWithAdaAndBea({ queueModule: AuthModuleQueue.Module, auth: QUEUED_AUTH_CONFIG });
}

/** Bea, as the module hands a user back. */
async function bea(wiring: AuthTestWiring): Promise<AuthUser>
{
    return await wiring.auth.findUserOrFail(2);
}

/** Asks for the signed-in user's address to change to the one posted, as an app's page posts it, and answers the outcome. */
async function askForAddressChange(context: RouteContext): Promise<HttpResponse>
{
    const report = await context.auth.requestEmailChange(await context.request.json<RequestEmailChangeInput>());

    return context.response.json({ outcome: report.outcome });
}

/**
 * Holds Cleo, id 3, verified and with `CLEO_PASSWORD`, signs her in,
 * and has her ask for her address to change to
 * `cleo.new@example.test`, which hands the code's email on. Fails loud
 * when the change was not saved. Cleo is held for this alone: asking
 * for a change of address needs the current password, and neither Ada
 * nor Bea has one.
 */
async function askToChangeCleosAddress(wiring: AuthTestWiring): Promise<void>
{
    wiring.database.hold(TestUsersTable.TABLE_NAME, [
        TestUsersTable.heldRow({ id: 3, email: "cleo@example.test", passwordHash: await wiring.hashes.make(CLEO_PASSWORD) }),
    ]);
    wiring.signInRoute();
    wiring.authRoute("POST", "/email-change", askForAddressChange);

    const cleo = await wiring.signedInClient("cleo@example.test", CLEO_PASSWORD);
    const asked = await cleo.send("POST", "/email-change", { json: { email: "cleo.new@example.test", currentPassword: CLEO_PASSWORD } });
    const answer = await asked.response.json() as { readonly outcome?: unknown };

    if (answer.outcome !== EmailChangeRequestOutcome.Requested)
    {
        throw new Error(`Asking to change Cleo's address was answered ${String(asked.response.status)} with ${JSON.stringify(answer)}.`);
    }
}

/** Changes Ada's verified address with `Auth.changeEmail()`, as an admin page does, which hands the notice to her old address on. */
async function changeAdasAddress(wiring: AuthTestWiring): Promise<void>
{
    AuthStatementAnswers.addressWritten(wiring.database, STAMP_AFTER_ADDRESS_CHANGE);
    await Auth.changeEmail(1, "ada.new@example.test");
}

/** One auth email, the call that asks for it, and the request its queued job carries. */
type QueuedAuthMail = readonly [description: string, askForTheEmail: (wiring: AuthTestWiring) => Promise<unknown>, queuedRequest: SendAuthMailRequest];

/** Each auth email asked for with `auth.mail.queued` on, and all its job may carry. */
const QUEUED_AUTH_MAILS: readonly QueuedAuthMail[] = [
    [
        "a reset link",
        async (_wiring) => await Passwords.sendResetLink("ada@example.test"),
        { kind: AuthMailKind.PasswordReset, userId: 1 },
    ],
    [
        "a magic link",
        async (_wiring) => await MagicLinks.send("ada@example.test"),
        { kind: AuthMailKind.MagicLink, userId: 1 },
    ],
    [
        "a first-password link",
        async (_wiring) => await Passwords.sendFirstPasswordLink(2),
        { kind: AuthMailKind.FirstPassword, userId: 2 },
    ],
    [
        "a verification code",
        async (wiring) => await EmailVerification.send(await bea(wiring)),
        { kind: AuthMailKind.EmailVerification, userId: 2 },
    ],
    [
        "the code for a change of address, sent to the new address,",
        askToChangeCleosAddress,
        { kind: AuthMailKind.EmailChangeCode, userId: 3 },
    ],
    [
        "the notice of a changed address, which also names both addresses and the time of the change,",
        changeAdasAddress,
        {
            kind: AuthMailKind.EmailChangeNotice,
            userId: 1,
            previousEmail: "ada@example.test",
            newEmail: "ada.new@example.test",
            changedAtMs: AuthTestWiring.FROZEN_AT.toEpochMilliseconds(),
        },
    ],
];

/**
 * Has the next `checkCount` checks of the gap in `tableName` answer that
 * nothing was sent within it, as Postgres answers once the link made
 * for an email that could not be sent was deleted, or once the code's
 * row is marked as one whose send failed, which the gap leaves out. The
 * fake still holds the row the INSERT gave it, since it changes nothing
 * a DELETE or an UPDATE sends.
 */
function answerGapAsClear(wiring: AuthTestWiring, tableName: string, checkCount: number): void
{
    for (let check = 0; check < checkCount; check += 1)
    {
        wiring.database.reshapeAnswerToNextStatementContaining(`select exists (select "${tableName}"`, () => ({
            rows: [{ c0: false }],
            affectedCount: 1,
            columnNames: ["c0"],
        }));
    }
}

/** The Auth channel's records whose message begins with `messageStart`, once the logger has written them. */
async function authRecordsBeginning(wiring: AuthTestWiring, messageStart: string): Promise<readonly LogRecord[]>
{
    return (await recordsCapturedOnChannel(wiring.log, "Auth")).filter((record) => record.message.startsWith(messageStart));
}

/** The kinds of auth email the in-memory driver was handed, in order. */
function kindsOfMailSent(wiring: AuthTestWiring): readonly string[]
{
    return wiring.mailDriver.sentMails.map((mail) => AuthMailReading.ofSent(mail).kind);
}

AuthTestWiring.installIsolation();

describe("AuthMailOutbox — with auth.mail.queued on, each email is a queued job", () =>
{
    test.each(QUEUED_AUTH_MAILS)("%s is queued as one SendAuthMailJob holding the kind and the user's id, never a token, code or link", async (_description, askForTheEmail, queuedRequest) =>
    {
        const wiring = await wiringWithAdaAndBea({ auth: QUEUED_AUTH_CONFIG });

        await askForTheEmail(wiring);

        expect(wiring.jobs.pushes.map((push) => [push.route, push.jobClass, push.payload])).toEqual([
            ["application-queue", SendAuthMailJob, queuedRequest],
        ]);
    });

    test("nothing is made or sent inside the call: the worker that runs the job makes the link", async () =>
    {
        const wiring = await wiringWithAdaAndBea({ auth: QUEUED_AUTH_CONFIG });

        await Passwords.sendResetLink("ada@example.test");

        expect(wiring.database.insertedRowsSoFar()).toEqual([]);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test("the job goes on the connection and the queue config/auth.ts names", async () =>
    {
        const wiring = await wiringWithAdaAndBea({ auth: { ...QUEUED_AUTH_CONFIG, mail: { queued: true, connection: "sync", queue: "auth-mail" } } });

        await Passwords.sendResetLink("ada@example.test");

        expect(wiring.jobs.pushes.map((push) => push.options)).toEqual([{ connection: "sync", queue: "auth-mail" }]);
    });

    test("with no connection or queue named, the job is given neither, so the queue's own defaults choose", async () =>
    {
        const wiring = await wiringWithAdaAndBea({ auth: QUEUED_AUTH_CONFIG });

        await Passwords.sendResetLink("ada@example.test");

        expect(wiring.jobs.pushes.map((push) => push.options)).toEqual([{}]);
    });

    test("a call that says what it did answers requested once its job is queued", async () =>
    {
        const wiring = await wiringWithAdaAndBea({ auth: QUEUED_AUTH_CONFIG });

        expect(await EmailVerification.send(await bea(wiring))).toEqual({ outcome: VerificationSendOutcome.Requested });
        expect(await Passwords.sendFirstPasswordLink(2)).toEqual({ outcome: FirstPasswordLinkOutcome.Requested });
    });

    test("with no Queue module, a call that says what it did is refused with AuthConfigInvalidError naming auth.mail.queued", async () =>
    {
        const wiring = await wiringWithAdaAndBea({ auth: QUEUED_AUTH_CONFIG, queueModule: AuthModuleQueue.None });

        const refusal = await FailureCapture.rejection(async () => await EmailVerification.send(await bea(wiring)), AuthConfigInvalidError);

        expect(refusal.configKeyPath).toBe("auth.mail.queued");
    });

    test("with no Queue module, a call that answers the same for every address still answers, and logs the refusal with the user's id and never the address", async () =>
    {
        const wiring = await wiringWithAdaAndBea({ auth: QUEUED_AUTH_CONFIG, queueModule: AuthModuleQueue.None });

        expect(await Passwords.sendResetLink("ada@example.test")).toBeUndefined();

        const records = await authRecordsBeginning(wiring, ONE_ANSWER_FAILURE_MESSAGE);

        expect(records.map((record) => [record.context["mailKind"], record.context["userId"]])).toEqual([[AuthMailKind.PasswordReset, 1]]);
        expect(String(records[0]?.context["error"])).toContain("auth.mail.queued");
        expect(JSON.stringify(records.map((record) => [record.message, record.context["error"], record.context["mailKind"]]))).not.toContain("ada@example.test");
    });

    test("a queue that cannot be written to is thrown from a call that says what it did", async () =>
    {
        const wiring = await wiringWithAdaAndBea({ auth: QUEUED_AUTH_CONFIG, queueModule: AuthModuleQueue.Module, queue: DATABASE_QUEUE_CONFIG });
        const queueFailure = new Error("The jobs table refused the row.");

        wiring.database.failStatementsContaining('insert into "jobs"', queueFailure);

        expect(await FailureCapture.rejection(async () => await EmailVerification.send(await bea(wiring)))).toBe(queueFailure);
    });

    test("a queue that cannot be written to is logged, never thrown, from a call that answers the same for every address", async () =>
    {
        const wiring = await wiringWithAdaAndBea({ auth: QUEUED_AUTH_CONFIG, queueModule: AuthModuleQueue.Module, queue: DATABASE_QUEUE_CONFIG });

        wiring.database.failStatementsContaining('insert into "jobs"', new Error("The jobs table refused the row."));

        expect(await Passwords.sendResetLink("ada@example.test")).toBeUndefined();
        expect(await MagicLinks.send("ada@example.test")).toBeUndefined();

        const records = await authRecordsBeginning(wiring, ONE_ANSWER_FAILURE_MESSAGE);

        expect(records.map((record) => [record.context["mailKind"], record.context["userId"], record.context["error"]])).toEqual([
            [AuthMailKind.PasswordReset, 1, "The jobs table refused the row."],
            [AuthMailKind.MagicLink, 1, "The jobs table refused the row."],
        ]);
    });
});

describe("AuthMailOutbox — with auth.mail.queued on, on a sync connection, the job runs inside the call", () =>
{
    test("a reset link's mail has arrived by the time the call returns", async () =>
    {
        const wiring = await wiringOnSyncConnection();

        await Passwords.sendResetLink("ada@example.test");

        expect(kindsOfMailSent(wiring)).toEqual([AuthMailKind.PasswordReset]);
    });

    test("PasswordResetRequestedEvent is dispatched inside the call, once the mail was handed over", async () =>
    {
        const wiring = await wiringOnSyncConnection();

        await Passwords.sendResetLink("ada@example.test");

        expect(wiring.events.onlyEventOf(PasswordResetRequestedEvent).userId).toBe(1);
    });

    test("a magic link and a verification code each arrive once", async () =>
    {
        const wiring = await wiringOnSyncConnection();

        await MagicLinks.send("ada@example.test");
        await EmailVerification.send(await bea(wiring));

        expect(kindsOfMailSent(wiring)).toEqual([AuthMailKind.MagicLink, AuthMailKind.EmailVerification]);
    });

    test("the verification mail carries the address of the verify page on app.url, with no token, code or address in it", async () =>
    {
        const wiring = await wiringOnSyncConnection();

        await EmailVerification.send(await bea(wiring));

        const verificationMail = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, "bea@example.test");

        expect(verificationMail.link).toBe(`${AuthTestWiring.APPLICATION_URL}/verify-email`);
        expect(verificationMail.link).not.toContain(verificationMail.code ?? "a code");
        expect(verificationMail.link).not.toContain("bea");
    });

    test("the verification code that arrived verifies its account", async () =>
    {
        const wiring = await wiringOnSyncConnection();

        await EmailVerification.send(await bea(wiring));
        await EmailVerification.verify(await bea(wiring), AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, "bea@example.test").code ?? "");

        expect(wiring.events.onlyEventOf(EmailVerifiedEvent).userId).toBe(2);
        expect(wiring.database.writeStatements().filter((statementText) => statementText.startsWith('update "users" set "email_verified_at"'))).toHaveLength(1);
    });

    test("a reset mail the mail server refuses is answered exactly as always, and the link made for it is deleted", async () =>
    {
        const wiring = await wiringOnSyncConnection();

        wiring.mailDriver.refuseRecipient("ada@example.test");

        expect(await Passwords.sendResetLink("ada@example.test")).toBeUndefined();

        const statements = wiring.database.statements();

        expect(FakeOrmDatabase.onlyStatementBeginning(statements, 'delete from "reset_tokens" where "reset_tokens"."id"').parameters)
            .toEqual([FakeOrmDatabase.onlyStatementBeginning(statements, 'insert into "reset_tokens"').parameters[0]]);
    });

    test("a reset mail that could not be sent dispatches no PasswordResetRequestedEvent", async () =>
    {
        const wiring = await wiringOnSyncConnection();

        wiring.mailDriver.refuseRecipient("ada@example.test");
        await Passwords.sendResetLink("ada@example.test");

        expect(wiring.events.eventsOf(PasswordResetRequestedEvent)).toEqual([]);
    });

    test("a verification mail the mail server refuses is answered send-failed with the error, whose cause is the mail module's refusal, and the call does not fail", async () =>
    {
        const wiring = await wiringOnSyncConnection();

        wiring.mailDriver.refuseRecipient("bea@example.test");

        const report = await EmailVerification.send(await bea(wiring));

        expect(report.outcome).toBe(VerificationSendOutcome.SendFailed);
        expect(report.outcome === VerificationSendOutcome.SendFailed ? report.error : null).toBeInstanceOf(AuthMailNotSentError);
        expect(report.outcome === VerificationSendOutcome.SendFailed ? report.error.cause : null).toBeInstanceOf(MailRejectedError);
    });

    test("a verification code whose mail could not be sent keeps its row, with no code and the time of the failure", async () =>
    {
        const wiring = await wiringOnSyncConnection();

        wiring.mailDriver.refuseRecipient("bea@example.test");
        await EmailVerification.send(await bea(wiring));

        const statements = wiring.database.statements();
        const failureRecord = FakeOrmDatabase.onlyStatementBeginning(statements, 'update "email_verification_codes"');

        expect(failureRecord.text).toContain('set "code_hash" = $1, "expires_at" = $2, "send_failed_at" = now()');
        expect(failureRecord.parameters).toEqual([null, null, FakeOrmDatabase.onlyStatementBeginning(statements, 'insert into "email_verification_codes"').parameters[0]]);
    });

    test("a verification that could not be sent is not held back when asked for again at once, and its mail arrives", async () =>
    {
        const wiring = await wiringOnSyncConnection();

        wiring.mailDriver.failNextSendWith(new Error("The mail server closed the connection."));
        await EmailVerification.send(await bea(wiring));
        answerGapAsClear(wiring, "email_verification_codes", 2);

        expect(await EmailVerification.send(await bea(wiring))).toEqual({ outcome: VerificationSendOutcome.Requested });
        expect(kindsOfMailSent(wiring)).toEqual([AuthMailKind.EmailVerification]);
    });

    test("a reset link that could not be sent is not held back when asked for again at once, and its mail arrives", async () =>
    {
        const wiring = await wiringOnSyncConnection();

        wiring.mailDriver.failNextSendWith(new Error("The mail server closed the connection."));
        await Passwords.sendResetLink("ada@example.test");
        answerGapAsClear(wiring, "reset_tokens", 2);
        await Passwords.sendResetLink("ada@example.test");

        expect(kindsOfMailSent(wiring)).toEqual([AuthMailKind.PasswordReset]);
    });

    test("the outbox logs nothing of its own for a send that failed in the job: the job's own exception chain reported it", async () =>
    {
        const wiring = await wiringOnSyncConnection();

        wiring.mailDriver.refuseRecipient("ada@example.test");
        wiring.mailDriver.refuseRecipient("bea@example.test");
        await Passwords.sendResetLink("ada@example.test");
        await EmailVerification.send(await bea(wiring));

        expect(await authRecordsBeginning(wiring, DIRECT_SEND_FAILURE_MESSAGE)).toEqual([]);
        expect(await authRecordsBeginning(wiring, ONE_ANSWER_FAILURE_MESSAGE)).toEqual([]);
    });
});

describe("AuthMailOutbox — with auth.mail.queued off, each email is sent inside the call", () =>
{
    test("the reset mail, the magic link, the verification code and the first-password link are each sent inside the call, once", async () =>
    {
        const wiring = await wiringWithAdaAndBea();

        await Passwords.sendResetLink("ada@example.test");
        await MagicLinks.send("ada@example.test");
        await EmailVerification.send(await bea(wiring));
        await Passwords.sendFirstPasswordLink(2);

        expect(kindsOfMailSent(wiring)).toEqual([
            AuthMailKind.PasswordReset,
            AuthMailKind.MagicLink,
            AuthMailKind.EmailVerification,
            AuthMailKind.FirstPassword,
        ]);
    });

    test("no job is queued for any of them", async () =>
    {
        const wiring = await wiringWithAdaAndBea();

        await Passwords.sendResetLink("ada@example.test");
        await MagicLinks.send("ada@example.test");
        await EmailVerification.send(await bea(wiring));
        await Passwords.sendFirstPasswordLink(2);

        expect(wiring.jobs.pushes).toEqual([]);
    });

    test("a reset mail the mail server refuses is answered exactly as always, and the link made for it is deleted", async () =>
    {
        const wiring = await wiringWithAdaAndBea();

        wiring.mailDriver.refuseRecipient("ada@example.test");

        expect(await Passwords.sendResetLink("ada@example.test")).toBeUndefined();

        const statements = wiring.database.statements();

        expect(FakeOrmDatabase.onlyStatementBeginning(statements, 'delete from "reset_tokens" where "reset_tokens"."id"').parameters)
            .toEqual([FakeOrmDatabase.onlyStatementBeginning(statements, 'insert into "reset_tokens"').parameters[0]]);
    });

    test("a first-password mail the mail server refuses is answered send-failed to the app's own code, with the mail module's refusal as the error's cause, and the link is deleted", async () =>
    {
        const wiring = await wiringWithAdaAndBea();

        wiring.mailDriver.refuseRecipient("bea@example.test");

        const report = await Passwords.sendFirstPasswordLink(2);

        expect(report.outcome).toBe(FirstPasswordLinkOutcome.SendFailed);
        expect(report.outcome === FirstPasswordLinkOutcome.SendFailed ? report.error.cause : null).toBeInstanceOf(MailRejectedError);

        const statements = wiring.database.statements();

        expect(FakeOrmDatabase.onlyStatementBeginning(statements, 'delete from "reset_tokens" where "reset_tokens"."id"').parameters)
            .toEqual([FakeOrmDatabase.onlyStatementBeginning(statements, 'insert into "reset_tokens"').parameters[0]]);
    });

    test("a first-password link that could not be sent is not held back when asked for again at once, and its mail arrives", async () =>
    {
        const wiring = await wiringWithAdaAndBea();

        wiring.mailDriver.failNextSendWith(new Error("The mail server closed the connection."));
        await Passwords.sendFirstPasswordLink(2);
        answerGapAsClear(wiring, "reset_tokens", 2);

        expect(await Passwords.sendFirstPasswordLink(2)).toEqual({ outcome: FirstPasswordLinkOutcome.Requested });
        expect(kindsOfMailSent(wiring)).toEqual([AuthMailKind.FirstPassword]);
    });

    test("a verification mail the mail server refuses is answered send-failed with the mail module's refusal as the error's cause, and the code's row is kept with no code", async () =>
    {
        const wiring = await wiringWithAdaAndBea();

        wiring.mailDriver.refuseRecipient("bea@example.test");

        const report = await EmailVerification.send(await bea(wiring));

        expect(report.outcome === VerificationSendOutcome.SendFailed ? report.error.cause : null).toBeInstanceOf(MailRejectedError);

        const statements = wiring.database.statements();

        expect(FakeOrmDatabase.onlyStatementBeginning(statements, 'update "email_verification_codes"').parameters)
            .toEqual([null, null, FakeOrmDatabase.onlyStatementBeginning(statements, 'insert into "email_verification_codes"').parameters[0]]);
    });

    test("a verification that could not be sent is not held back when asked for again at once, and a code is sent", async () =>
    {
        const wiring = await wiringWithAdaAndBea();

        wiring.mailDriver.failNextSendWith(new Error("The mail server closed the connection."));
        await EmailVerification.send(await bea(wiring));
        answerGapAsClear(wiring, "email_verification_codes", 2);

        expect(await EmailVerification.send(await bea(wiring))).toEqual({ outcome: VerificationSendOutcome.Requested });
        expect(kindsOfMailSent(wiring)).toEqual([AuthMailKind.EmailVerification]);
    });

    test("each mail that could not be sent is logged once on the Auth channel, with its kind and the user's id and never the address, since nothing else reports it", async () =>
    {
        const wiring = await wiringWithAdaAndBea();

        wiring.mailDriver.refuseRecipient("ada@example.test");
        wiring.mailDriver.refuseRecipient("bea@example.test");
        await Passwords.sendResetLink("ada@example.test");
        await Passwords.sendFirstPasswordLink(2);
        await EmailVerification.send(await bea(wiring));

        const records = await authRecordsBeginning(wiring, DIRECT_SEND_FAILURE_MESSAGE);

        expect(records.map((record) => [record.levelName, record.context["mailKind"], record.context["userId"]])).toEqual([
            ["ERROR", AuthMailKind.PasswordReset, 1],
            ["ERROR", AuthMailKind.FirstPassword, 2],
            ["ERROR", AuthMailKind.EmailVerification, 2],
        ]);
        expect(JSON.stringify(records.map((record) => [record.message, record.context["mailKind"], record.context["userId"]]))).not.toContain("example.test");
    });

    test("a fault that is not a failed send, such as a database's, is thrown from a call that says what it did, never answered as send-failed", async () =>
    {
        const wiring = await wiringWithAdaAndBea();
        const databaseFault = new Error("The database went away.");

        wiring.database.failNextStatementContaining('insert into "email_verification_codes"', databaseFault);

        expect(await FailureCapture.rejection(async () => await EmailVerification.send(await bea(wiring)))).toBe(databaseFault);
    });

    test("a fault that is not a failed send is logged, never thrown, from a call that answers the same for every address", async () =>
    {
        const wiring = await wiringWithAdaAndBea();

        wiring.database.failNextStatementContaining('insert into "reset_tokens"', new Error("The database went away."));

        expect(await Passwords.sendResetLink("ada@example.test")).toBeUndefined();
        expect((await authRecordsBeginning(wiring, ONE_ANSWER_FAILURE_MESSAGE)).map((record) => record.context["error"])).toEqual(["The database went away."]);
    });
});

describe("AuthMailOutbox.requireSendable() — what is refused before any address is looked up", () =>
{
    test("a call whose email has no mail class is refused with AuthMailNotConfiguredError naming the call, before any statement", async () =>
    {
        const wiring = await wiringWithAdaAndBea({ mailClasses: { magicLink: AccountsMagicLinkMail } });

        const refusal = await FailureCapture.rejection(async () => await Passwords.sendResetLink("ada@example.test"), AuthMailNotConfiguredError);

        expect(refusal.call).toBe("Passwords.sendResetLink()");
        expect(wiring.database.statements()).toEqual([]);
    });

    test("with auth.mail.queued off, a call made inside a database transaction is refused with AuthInTransactionError naming the setting, before any address is looked up", async () =>
    {
        const wiring = await wiringWithAdaAndBea();

        const refusal = await FailureCapture.rejection(
            async () => await wiring.database.manager.connection().transaction(async () => await Passwords.sendResetLink("ada@example.test")),
            AuthInTransactionError
        );

        expect(refusal.refusal).toBe(AuthTransactionRefusal.DirectMailInsideTransaction);
        expect(refusal.message).toContain("auth.mail.queued");
        expect(wiring.database.statements().filter((statement) => statement.text.includes('"users"'))).toEqual([]);
    });

    test("the mail class is judged before the transaction, so a call wrong in both is refused for its mail class", async () =>
    {
        const wiring = await wiringWithAdaAndBea({ mailClasses: { passwordReset: AccountsPasswordResetMail } });

        await FailureCapture.rejection(
            async () => await wiring.database.manager.connection().transaction(async () => await MagicLinks.send("ada@example.test")),
            AuthMailNotConfiguredError
        );
    });

    test("with auth.mail.queued on, a call inside a transaction is not refused: its job is left to the queue's own contract", async () =>
    {
        const wiring = await wiringWithAdaAndBea({ auth: QUEUED_AUTH_CONFIG });

        await wiring.database.manager.connection().transaction(async () => await Passwords.sendResetLink("ada@example.test"));

        expect(wiring.jobs.pushes.map((push) => push.jobClass)).toEqual([SendAuthMailJob]);
    });
});
