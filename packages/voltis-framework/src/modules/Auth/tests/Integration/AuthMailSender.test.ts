import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { VerificationCodeFormat } from "@voltis/modules/Auth/Codes/VerificationCodeFormat";
import { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import { AuthMailSendOutcome } from "@voltis/modules/Auth/Enums/AuthMailSendOutcome";
import { AuthFrameworkModuleMissingError } from "@voltis/modules/Auth/Errors/AuthFrameworkModuleMissingError";
import { AuthMailNotConfiguredError } from "@voltis/modules/Auth/Errors/AuthMailNotConfiguredError";
import { AuthMailNotSentError } from "@voltis/modules/Auth/Errors/AuthMailNotSentError";
import { AuthMailRequestError } from "@voltis/modules/Auth/Errors/AuthMailRequestError";
import { PasswordResetRequestedEvent } from "@voltis/modules/Auth/Events/PasswordResetRequestedEvent";
import { AuthMailSender } from "@voltis/modules/Auth/Internal/AuthMailSender";
import type { AuthMailClasses } from "@voltis/modules/Auth/Types/AuthMailClasses";
import type { SendAuthMailRequest } from "@voltis/modules/Auth/Types/SendAuthMailRequest";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { MailRejectedError } from "@voltis/modules/Mail/Errors/MailRejectedError";
import type { OutgoingMail } from "@voltis/modules/Mail/Types/OutgoingMail";
import { PropsRecordingEmailChangeCodeMail } from "@voltis/modules/Auth/tests/fixtures/auth-app/modules/LinksCodesCases/Application/Mail/PropsRecordingEmailChangeCodeMail";
import { PropsRecordingEmailChangeNoticeMail } from "@voltis/modules/Auth/tests/fixtures/auth-app/modules/LinksCodesCases/Application/Mail/PropsRecordingEmailChangeNoticeMail";
import { PropsRecordingEmailVerificationMail } from "@voltis/modules/Auth/tests/fixtures/auth-app/modules/LinksCodesCases/Application/Mail/PropsRecordingEmailVerificationMail";
import { PropsRecordingFirstPasswordMail } from "@voltis/modules/Auth/tests/fixtures/auth-app/modules/LinksCodesCases/Application/Mail/PropsRecordingFirstPasswordMail";
import { PropsRecordingMagicLinkMail } from "@voltis/modules/Auth/tests/fixtures/auth-app/modules/LinksCodesCases/Application/Mail/PropsRecordingMagicLinkMail";
import { PropsRecordingPasswordResetMail } from "@voltis/modules/Auth/tests/fixtures/auth-app/modules/LinksCodesCases/Application/Mail/PropsRecordingPasswordResetMail";
import { RenderFailingPasswordResetMail } from "@voltis/modules/Auth/tests/fixtures/auth-app/modules/LinksCodesCases/Application/Mail/RenderFailingPasswordResetMail";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthMailReading } from "@voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { AuthModuleBoot } from "@voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { installTestConfigRepository } from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import type { FakeOrmStatement } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The one class that sends an auth email, given which email and the
 * user's id, as a queue worker or the calling request runs it, over the
 * fake database and the in-memory mail driver.
 *
 * It makes the email's link or code itself, so none is ever a queued
 * job's data, and judges the user under a lock on their row. These cases
 * pin each refusal made under that lock (nothing stored, nothing sent),
 * the props each kind of email is handed and nothing beyond them, a send
 * that fails (the link deleted, a code kept as one that could not be
 * sent, the mailer's failure as the cause, and no secret in the error or
 * the log), when the reset event goes out, and the order in which a
 * missing mail class or a missing framework module is reported.
 */

/** The six props-recording mail classes, one for each auth email, which write the names of the props they were handed. */
const PROPS_RECORDING_MAIL_CLASSES = {
    passwordReset: PropsRecordingPasswordResetMail,
    firstPassword: PropsRecordingFirstPasswordMail,
    emailVerification: PropsRecordingEmailVerificationMail,
    magicLink: PropsRecordingMagicLinkMail,
    emailChangeCode: PropsRecordingEmailChangeCodeMail,
    emailChangeNotice: PropsRecordingEmailChangeNoticeMail,
};

const CODES_TABLE = "email_verification_codes";

/** The mail classes of an app that named one for the magic link alone, so it has none for a reset. */
const MAGIC_LINK_CLASS_ALONE: AuthMailClasses = { magicLink: PropsRecordingMagicLinkMail };

/** A notice of Ada's change of address, as the change hands one on. */
const NOTICE_REQUEST: SendAuthMailRequest = {
    kind: AuthMailKind.EmailChangeNotice,
    userId: 1,
    previousEmail: "ada@example.test",
    newEmail: "ada@new.example.test",
    changedAtMs: TestUsersTable.STORED_AT.toEpochMilliseconds(),
};

/** A wiring whose fake database holds Ada with `heldUser` over the defaults, unless `heldUser` is `null`. */
async function wiringWithAda(
    heldUser: Parameters<typeof TestUsersTable.heldRow>[0] | null = {},
    options: AuthTestWiringOptions = {}
): Promise<AuthTestWiring>
{
    return await AuthTestWiring.create({ ...(heldUser === null ? {} : { heldUsers: [TestUsersTable.heldRow(heldUser)] }), ...options });
}

/** The sender the module built, as its jobs and outbox are handed it. */
async function senderOf(container: ServiceContainer): Promise<AuthMailSender>
{
    // The container only uses the class as a lookup token, as the module's own registration does.
    return await container.resolve(AuthMailSender as unknown as ServiceConstructor<AuthMailSender>);
}

/** The request for one email of `kind` for Ada, as a job is handed it. */
function requestFor(kind: Exclude<AuthMailKind, typeof AuthMailKind.EmailChangeNotice>): SendAuthMailRequest
{
    return { kind: kind, userId: 1 };
}

/** The names of the props a props-recording mail class was handed, read off its `PROPS:` line. */
function propNamesHandedTo(mail: OutgoingMail): string
{
    const propsLine = (mail.text ?? "").split("\n").map((line) => line.trim()).find((line) => line.startsWith("PROPS:"));

    if (propsLine === undefined)
    {
        throw new Error("The mail has no PROPS line, so it was not sent with a props-recording mail class.");
    }

    return propsLine.slice("PROPS:".length);
}

/** The one statement that begins with `leadingText`; fails naming how many did otherwise. */
function onlyStatementBeginning(wiring: AuthTestWiring, leadingText: string): FakeOrmStatement
{
    const matching = wiring.database.statements().filter((statement) => statement.text.startsWith(leadingText));
    const [onlyMatch] = matching;

    if (onlyMatch === undefined || matching.length !== 1)
    {
        throw new Error(`Expected one statement beginning '${leadingText}', and ${String(matching.length)} were sent.`);
    }

    return onlyMatch;
}

/** Has the next UPDATE of the codes table answer one filled change of address, as Postgres does for a change that waits for its code. */
function answerOneWaitingChange(wiring: AuthTestWiring): void
{
    wiring.database.reshapeAnswerToNextStatementContaining(`update "${CODES_TABLE}" set "code_hash"`, () => ({
        rows: [{ c0: "the-change-row", c1: "ada@new.example.test", c2: TestUsersTable.STORED_AT.plus({ minutes: 15 }) }],
        affectedCount: 1,
        columnNames: ["c0", "c1", "c2"],
    }));
}

AuthTestWiring.installIsolation();

describe("AuthMailSender — each refusal is judged under the lock, and stores and sends nothing", () =>
{
    test.each([
        ["a user who is gone", AuthMailKind.PasswordReset, null, null, AuthMailSendOutcome.UserGone],
        ["a verification code for an address that is verified", AuthMailKind.EmailVerification, {}, null, AuthMailSendOutcome.AlreadyVerified],
        ["a magic link for an address that is not verified", AuthMailKind.MagicLink, { emailVerifiedAt: null }, null, AuthMailSendOutcome.NotVerified],
        ["a first-password link for an account that has a password", AuthMailKind.FirstPassword, { passwordHash: "a-stored-hash" }, null, AuthMailSendOutcome.AlreadyHasPassword],
        ["a reset link inside the gap", AuthMailKind.PasswordReset, {}, "reset_tokens", AuthMailSendOutcome.TooSoon],
        ["a first-password link inside the reset links' gap", AuthMailKind.FirstPassword, {}, "reset_tokens", AuthMailSendOutcome.TooSoon],
        ["a magic link inside the gap", AuthMailKind.MagicLink, {}, "magic_login_links", AuthMailSendOutcome.TooSoon],
        ["a verification code inside the gap", AuthMailKind.EmailVerification, { emailVerifiedAt: null }, CODES_TABLE, AuthMailSendOutcome.TooSoon],
        ["a code for a change of address that no longer waits", AuthMailKind.EmailChangeCode, {}, null, AuthMailSendOutcome.NoChangeWaiting],
    ] as const)("%s is answered with its reason, and nothing is stored or sent", async (_description, kind, heldUser, recentRowTable, expectedOutcome) =>
    {
        const wiring = await wiringWithAda(heldUser);

        if (recentRowTable !== null)
        {
            wiring.database.hold(recentRowTable, [{ id: "a-row-made-a-minute-ago", user_id: 1 }]);
        }

        const outcome = await (await senderOf(wiring.container)).send(requestFor(kind));

        expect(outcome).toBe(expectedOutcome);
        expect(wiring.database.insertedRowsSoFar()).toEqual([]);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test("the user is judged on their row as it is read under the lock, inside the transaction the link would be made in", async () =>
    {
        const wiring = await wiringWithAda({ passwordHash: "a-stored-hash" });

        await (await senderOf(wiring.container)).send(requestFor(AuthMailKind.FirstPassword));

        expect(wiring.database.statements().map((statement) => statement.text.split(" ")[0])).toEqual(["begin", "select", "commit"]);
        expect(wiring.database.statements()[1]?.text).toEndWith(" for update");
    });

    test("an id the users table's key cannot hold names no user, and no statement is sent with it", async () =>
    {
        const wiring = await wiringWithAda();

        const outcome = await (await senderOf(wiring.container)).send({ kind: AuthMailKind.PasswordReset, userId: "ada" });

        expect(outcome).toBe(AuthMailSendOutcome.UserGone);
        expect(wiring.database.statements().filter((statement) => statement.text.includes('"users"'))).toEqual([]);
    });
});

describe("AuthMailSender — what each kind of email is handed", () =>
{
    test.each([
        ["a reset link", AuthMailKind.PasswordReset, {}, "expiresAt,resetUrl"],
        ["a first-password link", AuthMailKind.FirstPassword, {}, "expiresAt,setPasswordUrl"],
        ["a magic link", AuthMailKind.MagicLink, {}, "expiresAt,signInUrl"],
        ["a verification code", AuthMailKind.EmailVerification, { emailVerifiedAt: null }, "code,expiresAt,verifyUrl"],
        ["the code for a change of address", AuthMailKind.EmailChangeCode, {}, "code,expiresAt"],
    ] as const)("the email for %s is handed exactly the props its base declares, and nothing such as a bare token", async (_description, kind, heldUser, expectedPropNames) =>
    {
        const wiring = await wiringWithAda(heldUser, { mailClasses: PROPS_RECORDING_MAIL_CLASSES });

        if (kind === AuthMailKind.EmailChangeCode)
        {
            answerOneWaitingChange(wiring);
        }

        expect(await (await senderOf(wiring.container)).send(requestFor(kind))).toBe(AuthMailSendOutcome.Sent);
        expect(wiring.mailDriver.sentMails.map(propNamesHandedTo)).toEqual([expectedPropNames]);
    });

    test("the notice of a changed address is handed the new address and the time of the change", async () =>
    {
        const wiring = await wiringWithAda({}, { mailClasses: PROPS_RECORDING_MAIL_CLASSES });

        await (await senderOf(wiring.container)).send(NOTICE_REQUEST);

        const notice = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, "ada@example.test");

        expect(wiring.mailDriver.sentMails.map(propNamesHandedTo)).toEqual(["changedAt,newEmail"]);
        expect(notice.newEmail).toBe("ada@new.example.test");
    });

    test("a code is handed over as two groups of four, the form an email shows it in, and it is the code whose hash was stored", async () =>
    {
        const wiring = await wiringWithAda({ emailVerifiedAt: null });

        await (await senderOf(wiring.container)).send(requestFor(AuthMailKind.EmailVerification));

        const mailedCode = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, "ada@example.test").code ?? "";
        const storedHash = String(onlyStatementBeginning(wiring, `insert into "${CODES_TABLE}"`).parameters[4]);

        expect(mailedCode).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
        expect(await wiring.hashes.verify(VerificationCodeFormat.readTyped(mailedCode) ?? "", storedHash)).toBe(true);
    });

    test("a link's address carries the one token whose hash was stored, so the link that arrives is the link that works", async () =>
    {
        const wiring = await wiringWithAda();

        await (await senderOf(wiring.container)).send(requestFor(AuthMailKind.PasswordReset));

        const mailedToken = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, "ada@example.test").token ?? "";

        expect(onlyStatementBeginning(wiring, 'insert into "reset_tokens"').parameters[3])
            .toBe(createHash("sha512").update(mailedToken, "utf8").digest("hex"));
    });

    test("the code for a change of address is mailed to the address the change is to, never the address the account has now", async () =>
    {
        const wiring = await wiringWithAda();

        answerOneWaitingChange(wiring);
        await (await senderOf(wiring.container)).send(requestFor(AuthMailKind.EmailChangeCode));

        expect(wiring.mailDriver.sentMails.map((mail) => mail.to.map((recipient) => recipient.address))).toEqual([["ada@new.example.test"]]);
    });

    test("the notice is sent to the address the account had, and reads and writes nothing in the database", async () =>
    {
        const wiring = await wiringWithAda();

        await (await senderOf(wiring.container)).send(NOTICE_REQUEST);

        expect(wiring.mailDriver.sentMails.map((mail) => mail.to.map((recipient) => recipient.address))).toEqual([["ada@example.test"]]);
        expect(wiring.database.statements()).toEqual([]);
    });
});

describe("AuthMailSender — a send that fails", () =>
{
    test("the mailer's refusal is thrown as AuthMailNotSentError naming the email, with what the mailer threw as its cause", async () =>
    {
        const wiring = await wiringWithAda();

        wiring.mailDriver.refuseRecipient("ada@example.test");

        const failure = await FailureCapture.rejection(
            async () => await (await senderOf(wiring.container)).send(requestFor(AuthMailKind.PasswordReset)),
            AuthMailNotSentError
        );

        expect(failure.mailKind).toBe(AuthMailKind.PasswordReset);
        expect(failure.cause).toBeInstanceOf(MailRejectedError);
    });

    test("a link whose email could not be sent is deleted by its id, once the transaction that made it has committed", async () =>
    {
        const wiring = await wiringWithAda();

        wiring.mailDriver.refuseRecipient("ada@example.test");
        await FailureCapture.rejection(async () => await (await senderOf(wiring.container)).send(requestFor(AuthMailKind.MagicLink)), AuthMailNotSentError);

        const insertedLinkId = onlyStatementBeginning(wiring, 'insert into "magic_login_links"').parameters[0];
        const statementTexts = wiring.database.statements().map((statement) => statement.text);
        const withdrawal = onlyStatementBeginning(wiring, 'delete from "magic_login_links" where "magic_login_links"."id"');

        expect(withdrawal.parameters).toEqual([insertedLinkId]);
        expect(statementTexts.indexOf(withdrawal.text)).toBeGreaterThan(statementTexts.lastIndexOf("commit"));
    });

    test("a verification code whose email could not be sent keeps its row, with no code and the time of the failure", async () =>
    {
        const wiring = await wiringWithAda({ emailVerifiedAt: null });

        wiring.mailDriver.refuseRecipient("ada@example.test");
        await FailureCapture.rejection(
            async () => await (await senderOf(wiring.container)).send(requestFor(AuthMailKind.EmailVerification)),
            AuthMailNotSentError
        );

        const insertedCodeId = onlyStatementBeginning(wiring, `insert into "${CODES_TABLE}"`).parameters[0];
        const failureRecord = onlyStatementBeginning(wiring, `update "${CODES_TABLE}"`);

        expect(failureRecord.text).toContain('set "code_hash" = $1, "expires_at" = $2, "send_failed_at" = now()');
        expect(failureRecord.parameters).toEqual([null, null, insertedCodeId]);
        expect(wiring.database.writeStatements().filter((statementText) => statementText.startsWith(`delete from "${CODES_TABLE}" where "${CODES_TABLE}"."id"`)))
            .toEqual([]);
    });

    test("a change of address whose code could not be sent stays waiting, kept as one whose code could not be sent", async () =>
    {
        const wiring = await wiringWithAda();

        answerOneWaitingChange(wiring);
        wiring.mailDriver.refuseRecipient("ada@new.example.test");
        await FailureCapture.rejection(
            async () => await (await senderOf(wiring.container)).send(requestFor(AuthMailKind.EmailChangeCode)),
            AuthMailNotSentError
        );

        const failureRecord = wiring.database.statements().filter((statement) => statement.text.includes('"send_failed_at" = now()'));

        expect(failureRecord.map((statement) => statement.parameters)).toEqual([[null, null, "the-change-row"]]);
        expect(wiring.database.writeStatements().filter((statementText) => statementText.startsWith("delete"))).toEqual([]);
    });

    test("an email the app's own mail class could not render is a send that failed, and the link made for it is deleted", async () =>
    {
        const wiring = await wiringWithAda({}, { mailClasses: { ...AuthTestWiring.FIXTURE_MAIL_CLASSES, passwordReset: RenderFailingPasswordResetMail } });

        const failure = await FailureCapture.rejection(
            async () => await (await senderOf(wiring.container)).send(requestFor(AuthMailKind.PasswordReset)),
            AuthMailNotSentError
        );

        expect(failure.message).toContain(RenderFailingPasswordResetMail.RENDER_FAILURE_MESSAGE);
        expect(onlyStatementBeginning(wiring, 'delete from "reset_tokens" where "reset_tokens"."id"').parameters)
            .toEqual([onlyStatementBeginning(wiring, 'insert into "reset_tokens"').parameters[0]]);
    });

    test("a failed send dispatches no PasswordResetRequestedEvent, since no email was handed over", async () =>
    {
        const wiring = await wiringWithAda();

        wiring.mailDriver.refuseRecipient("ada@example.test");
        await FailureCapture.rejection(async () => await (await senderOf(wiring.container)).send(requestFor(AuthMailKind.PasswordReset)), AuthMailNotSentError);

        expect(wiring.events.eventsOf(PasswordResetRequestedEvent)).toEqual([]);
    });

    test("when taking the link back fails too, that is logged with the user's id and no token, and the send's own failure is what is thrown", async () =>
    {
        const wiring = await wiringWithAda();

        wiring.mailDriver.refuseRecipient("ada@example.test");
        wiring.database.failNextStatementContaining('delete from "reset_tokens" where "reset_tokens"."id"', new Error("The connection was reset."));

        const failure = await FailureCapture.rejection(
            async () => await (await senderOf(wiring.container)).send(requestFor(AuthMailKind.PasswordReset)),
            AuthMailNotSentError
        );
        const authRecords = await recordsCapturedOnChannel(wiring.log, "Auth");

        expect(failure.cause).toBeInstanceOf(MailRejectedError);
        expect(authRecords.map((record) => [record.levelName, Object.keys(record.context).sort(), record.context["userId"], record.context["error"]]))
            .toEqual([["ERROR", ["error", "stack", "userId"], 1, "The connection was reset."]]);
        expect(JSON.stringify(authRecords.map((record) => [record.message, record.context["error"]]))).not.toContain("token=");
    });

    test.each([
        ["reset", AuthMailKind.PasswordReset, {}, "so the link made for it was deleted"],
        ["first-password", AuthMailKind.FirstPassword, {}, "so the link made for it was deleted"],
        ["magic link", AuthMailKind.MagicLink, {}, "so the link made for it was deleted"],
        ["verification", AuthMailKind.EmailVerification, { emailVerifiedAt: null }, "the verification code it was for is kept as one that could not be sent"],
        ["change-of-address code", AuthMailKind.EmailChangeCode, {}, "the change of email address it was for is kept as one whose code could not be sent"],
    ] as const)("the error for a %s email that could not be sent says what was taken back, and holds no link and no code", async (_description, kind, heldUser, expectedPhrase) =>
    {
        const wiring = await wiringWithAda(heldUser);

        if (kind === AuthMailKind.EmailChangeCode)
        {
            answerOneWaitingChange(wiring);
        }

        wiring.mailDriver.failNextSendWith(new Error("The mail server closed the connection."));

        const failure = await FailureCapture.rejection(async () => await (await senderOf(wiring.container)).send(requestFor(kind)), AuthMailNotSentError);

        expect(failure.message).toContain(expectedPhrase);
        expect(failure.message).not.toContain(AuthTestWiring.APPLICATION_URL);
        expect(failure.message).not.toMatch(/[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}/);
    });

    test("the error for a notice that could not be sent says the change stands all the same", async () =>
    {
        const wiring = await wiringWithAda();

        wiring.mailDriver.failNextSendWith(new Error("The mail server closed the connection."));

        const failure = await FailureCapture.rejection(async () => await (await senderOf(wiring.container)).send(NOTICE_REQUEST), AuthMailNotSentError);

        expect(failure.mailKind).toBe(AuthMailKind.EmailChangeNotice);
        expect(failure.message).toContain("was not told of the change, which stands all the same");
    });
});

describe("AuthMailSender — PasswordResetRequestedEvent", () =>
{
    test("is dispatched once a reset link's email was handed to the mailer, naming the user", async () =>
    {
        const wiring = await wiringWithAda();

        await (await senderOf(wiring.container)).send(requestFor(AuthMailKind.PasswordReset));

        expect(wiring.events.onlyEventOf(PasswordResetRequestedEvent).userId).toBe(1);
    });

    test("is never dispatched for a first-password link, though it is kept with the reset links", async () =>
    {
        const wiring = await wiringWithAda();

        expect(await (await senderOf(wiring.container)).send(requestFor(AuthMailKind.FirstPassword))).toBe(AuthMailSendOutcome.Sent);
        expect(wiring.events.eventsOf(PasswordResetRequestedEvent)).toEqual([]);
    });
});

describe("AuthMailSender — an application without what an email needs", () =>
{
    test("no mail class named for the email is refused with AuthMailNotConfiguredError, naming the key and the base, before anything is read", async () =>
    {
        const wiring = await wiringWithAda({}, { mailClasses: MAGIC_LINK_CLASS_ALONE });

        const refusal = await FailureCapture.rejection(
            async () => await (await senderOf(wiring.container)).send(requestFor(AuthMailKind.PasswordReset)),
            AuthMailNotConfiguredError
        );

        expect([refusal.declarationKey, refusal.baseClassName]).toEqual(["passwordReset", "PasswordResetMail"]);
        expect(wiring.database.statements()).toEqual([]);
    });

    test("no Mail module is refused with AuthFrameworkModuleMissingError naming Mail, before anything is read", async () =>
    {
        const wiring = await wiringWithAda({}, { withMail: false });

        const refusal = await FailureCapture.rejection(
            async () => await (await senderOf(wiring.container)).send(requestFor(AuthMailKind.PasswordReset)),
            AuthFrameworkModuleMissingError
        );

        expect(refusal.moduleName).toBe("Mail");
        expect(wiring.database.statements()).toEqual([]);
    });

    test("the missing mail class is reported before the missing Mail module, since naming the class is the app's own fix", async () =>
    {
        const wiring = await wiringWithAda({}, { withMail: false, mailClasses: MAGIC_LINK_CLASS_ALONE });

        await FailureCapture.rejection(
            async () => await (await senderOf(wiring.container)).send(requestFor(AuthMailKind.PasswordReset)),
            AuthMailNotConfiguredError
        );
    });

    describe("an application whose kernel has no Database module", () =>
    {
        const databases: FakeOrmDatabase[] = [];

        afterEach(async () =>
        {
            for (const database of databases.splice(0))
            {
                await database.release();
            }
        });

        test("is refused with AuthFrameworkModuleMissingError naming Database at the first statement, and nothing is sent", async () =>
        {
            // The fake's manager drives the session's services, and is not
            // registered on the container, as a kernel built without the
            // Database module has none to find.
            const database = FakeOrmDatabase.bind();
            const booted = await AuthModuleBoot.boot(installTestConfigRepository(), {
                container: createTestServiceContainer(),
                databaseManager: database.manager,
            });

            databases.push(database);
            booted.auth.configure({ users: TestUsersTable.forAuthConfigure(TestUsersTable.bigint), mail: AuthTestWiring.FIXTURE_MAIL_CLASSES });

            const refusal = await FailureCapture.rejection(
                async () => await (await senderOf(booted.container)).send(requestFor(AuthMailKind.PasswordReset)),
                AuthFrameworkModuleMissingError
            );

            expect(refusal.moduleName).toBe("Database");
            expect(booted.mailDriver?.sentMails).toEqual([]);

            await booted.authModule.shutdown(booted.container);
        });
    });
});

describe("AuthMailSender.sendQueued() — a queued job's payload", () =>
{
    test("is read as untrusted before anything is done: a payload that is not what the framework queues sends nothing and reads nothing", async () =>
    {
        const wiring = await wiringWithAda();

        const refusal = await FailureCapture.rejection(
            async () => await (await senderOf(wiring.container)).sendQueued({ kind: "password-reset", userId: 1.5 }),
            AuthMailRequestError
        );

        expect(refusal.field).toBe("userId");
        expect(wiring.database.statements()).toEqual([]);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test("answers the request as it was read with what was done about it", async () =>
    {
        const wiring = await wiringWithAda();

        const answer = await (await senderOf(wiring.container)).sendQueued({ kind: "magic-link", userId: 1, token: "planted" });

        expect(answer).toEqual({ request: { kind: AuthMailKind.MagicLink, userId: 1 }, sendOutcome: AuthMailSendOutcome.Sent });
    });
});
