import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { VerificationCodeFormat } from "@voltis/modules/Auth/Codes/VerificationCodeFormat";
import { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import { InvalidVerificationCodeException } from "@voltis/modules/Auth/Exceptions/InvalidVerificationCodeException";
import { AuthLinkTokenFormat } from "@voltis/modules/Auth/Links/AuthLinkTokenFormat";
import { Passwords } from "@voltis/modules/Auth/Passwords";
import type { Application } from "@voltis/modules/System/Application";
import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import type { ComposedAuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { AuthLiveStore } from "@voltis/modules/Testing/Internal/Auth/AuthLiveStore";
import type { StoredAuthRow } from "@voltis/modules/Testing/Internal/Auth/AuthLiveStore";
import { AuthMailReading } from "@voltis/modules/Testing/Internal/Auth/AuthMailReading";
import type { ReadAuthMail } from "@voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { QueuedAuthMailJobs } from "@voltis/modules/Testing/Internal/Auth/QueuedAuthMailJobs";
import { SignedInLiveClient } from "@voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import type { JobRowTable } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import type { SessionLiveAnswer } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";

/**
 * Auth email queued on the database connection and sent by real
 * `queue:work` processes, on real Postgres, to a mail server on the
 * machine. A queued auth email's job carries which email and the
 * user's id and nothing secret, and the worker makes the link or code
 * as it sends, so these cases pin, for each email: what its job holds,
 * that one worker sends it once to the right address, and what a page
 * reads before and after the worker has run. A send the mail server
 * refuses ends its job in the failed jobs table after its one attempt,
 * leaves no link anyone could use, and keeps a code or a change of
 * address as one whose code could not be sent, which the person can
 * have sent again at once. A change of address cancelled while its
 * code's job waits sends nothing, and its code confirms nothing.
 *
 * Every email is asked for through the app booted in this process, over
 * a socket where a visitor asks for it, and each case starts from an
 * empty schema of the test file's own.
 *
 * Runs only under the open gate (`bun run test:auth:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_mail_workers" });

/** The password every user these cases sign up with is given. */
const PASSWORD: string = "correct horse battery";

/** The files of the `MailProbe` module, which adds the routes for a magic link, a verification code and a change of address. */
const MAIL_PROBE_PATHS: readonly string[] = [
    "modules/MailProbe/MailProbeModule.ts",
    "modules/MailProbe/Interface/Routes/mail-probe.routes.ts",
];

/** What the local mail server says when it refuses a message, which a worker's error carries as the reason. */
const LOCAL_SERVER_REFUSAL: string = "The message was refused by the local test server";

/** Room for a case's boot, its workers' starts and exits, and its own reads. */
const WORKERS_AND_READS_MS: number = 60_000;

/** The time a case with spawned workers may take: the wait for the turn of the hour at its longest, and the case's own work. */
const WORKER_CASE_TIMEOUT_MS: number = QueueLiveApp.LONGEST_HOUR_TURN_WAIT_MS + WORKERS_AND_READS_MS;

/** The auth live app served in this process with its auth email queued, and the local mail server it sends to. */
type QueuedMailApp = {
    readonly app: ComposedAuthLiveApp;
    readonly application: Application;
    readonly server: LocalSmtpServer;
    readonly store: AuthLiveStore;
};

/** One auth email asked for: whose account it is for, where it goes, and what the call that asked for it answered. */
type AskedForEmail = {
    /** The user's id as the app hands it back, which the email's job carries. */
    readonly userId: unknown;

    /** The address the account has. */
    readonly accountAddress: string;

    /** The address the email is sent to: the account's, or for a change of address, the one it is to. */
    readonly recipient: string;

    /** The answer of the request or the call that asked for the email. */
    readonly answer: unknown;

    /** The client signed in as the user, when the email was asked for by a signed-in visitor. */
    readonly client: SignedInLiveClient | null;
};

/** How a case asks for one kind of auth email, from a user it makes for the purpose. */
type EmailAsker = (fixture: QueuedMailApp) => Promise<AskedForEmail>;

/** Whether an email carries a link or a code a person could use, named as a case compares it. */
type CarriedSecret = "a link with a token" | "a code of two groups of four" | "neither";

/** A user a visitor is signed in as, and the user's id as the app hands it back. */
type SignedInUser = {
    readonly client: SignedInLiveClient;
    readonly userId: unknown;
};

/** An email asked for while the mail server would refuse it, the worker that tried to send it, and the user's row from before that worker ran. */
type RefusedSend = {
    readonly fixture: QueuedMailApp;
    readonly asked: AskedForEmail;
    readonly worker: SubprocessApp;
    readonly userRowBefore: StoredAuthRow | null;
};

/** The queue's tables, as a case compares the jobs of the application's own queues in them. */
type JobTablesSnapshot = {
    readonly waiting: readonly Readonly<Record<string, unknown>>[];
    readonly finished: readonly Readonly<Record<string, unknown>>[];
    readonly failed: readonly Readonly<Record<string, unknown>>[];
};

/**
 * The auth live app served in this process, with every auth email
 * queued on the database connection, the `MailProbe` routes, and a
 * local mail server as its mailer. A case's workers may run across the
 * turn of the hour, where the framework's hourly prune is queued, so it
 * starts clear of that turn.
 */
async function servedWithQueuedMail(caseName: string): Promise<QueuedMailApp>
{
    await QueueLiveApp.waitUntilClearOfTheHourTurn();

    const server = await LocalSmtpServer.start();
    const { app, application } = await AuthLiveApp.serve(harness, {
        applicationName: `voltis-live-auth-mail-${caseName}`,
        mailer: server.mailerConfig(),
        queuesMail: true,
        extraOverrides: LiveApp.overridesAtTheirPaths(MAIL_PROBE_PATHS, AuthLiveApp.OVERRIDES_BASE),
    });

    return { app: app, application: application, server: server, store: new AuthLiveStore(harness) };
}

/** A request's status, and its body as JSON, or `null` for an answer with no content. */
function answerOf(response: SessionLiveAnswer): { readonly status: number; readonly body: unknown }
{
    return { status: response.status, body: response.body === "" ? null : JSON.parse(response.body) };
}

/** The id of the user with `address`, as the app hands it back and queues it. */
async function appUserIdOf(address: string): Promise<unknown>
{
    return TestUsersTable.rowOf(await AuthLiveApp.userWithAddress(address)).id;
}

/** A user made by the app's own code with a verified address, and a visitor signed in as them. */
async function verifiedUserSignedIn(fixture: QueuedMailApp, address: string): Promise<SignedInUser>
{
    const userId = await AuthLiveApp.createUser({ email: address, password: PASSWORD, emailVerified: true });

    return { client: await SignedInLiveClient.signedIn(fixture.application, address, PASSWORD), userId: userId };
}

/** A password reset link, asked for by a guest at the forgotten-password page. */
const askForResetLink: EmailAsker = async function(fixture)
{
    const userId = await AuthLiveApp.createUser({ email: "ada@example.test", password: PASSWORD });
    const guest = new SignedInLiveClient(fixture.application);
    const asked = await guest.send("POST", "/password/forgot", { json: { email: "ada@example.test" } });

    return {
        userId: userId,
        accountAddress: "ada@example.test",
        recipient: "ada@example.test",
        answer: answerOf(asked),
        client: null,
    };
};

/** A first-password link, sent by the app's own code to an account made with no password. */
const askForFirstPasswordLink: EmailAsker = async function()
{
    const userId = await AuthLiveApp.createUser({ email: "ada@example.test", password: null });
    const sent = await Passwords.sendFirstPasswordLink(userId);

    return { userId: userId, accountAddress: "ada@example.test", recipient: "ada@example.test", answer: sent, client: null };
};

/** A magic link, asked for by a guest for an account whose address is verified. */
const askForMagicLink: EmailAsker = async function(fixture)
{
    const userId = await AuthLiveApp.createUser({ email: "ada@example.test", password: PASSWORD, emailVerified: true });
    const guest = new SignedInLiveClient(fixture.application);
    const asked = await guest.send("POST", "/mail-probe/magic-link", { json: { email: "ada@example.test" } });

    return {
        userId: userId,
        accountAddress: "ada@example.test",
        recipient: "ada@example.test",
        answer: answerOf(asked),
        client: null,
    };
};

/** An email verification code, asked for by a visitor who has just signed up. */
const askForVerificationCode: EmailAsker = async function(fixture)
{
    const { client } = await SignedInLiveClient.signedUp(fixture.application, "ada@example.test", PASSWORD);
    const userId = await appUserIdOf("ada@example.test");
    const asked = await client.send("POST", "/mail-probe/verification");

    return { userId: userId, accountAddress: "ada@example.test", recipient: "ada@example.test", answer: answerOf(asked), client: client };
};

/** The code for a change of address, asked for by a signed-in visitor with their current password, and sent to the new address. */
const askForEmailChangeCode: EmailAsker = async function(fixture)
{
    const { client } = await SignedInLiveClient.signedUp(fixture.application, "ada@example.test", PASSWORD);
    const userId = await appUserIdOf("ada@example.test");
    const asked = await client.send("POST", "/mail-probe/email-change", { json: { email: "ada.new@example.test", currentPassword: PASSWORD } });

    return { userId: userId, accountAddress: "ada@example.test", recipient: "ada.new@example.test", answer: answerOf(asked), client: client };
};

/** A `204` with no body: the answer a request for a reset link or a magic link gives every address, and a cancel's. */
const ANSWERED_WITH_NO_CONTENT = { status: 204, body: null };

/** The answer of a request whose email was handed over to be sent. */
const ANSWERED_REQUESTED = { status: 200, body: { outcome: "requested" } };

/** Every job of the application's own queues, in each of the queue's tables, with the columns a case compares. */
async function jobTables(): Promise<JobTablesSnapshot>
{
    const rowsOf = async (table: JobRowTable, columns: readonly string[]): Promise<readonly Readonly<Record<string, unknown>>[]> =>
    {
        return await QueueLiveApp.applicationRowsOf(harness, table, { columns: columns, orderBy: "created_at, id" });
    };

    return {
        waiting: await rowsOf("jobs", ["job", "kind", "queue", "run_once", "max_attempts", "payload"]),
        finished: await rowsOf("finished_jobs", ["job", "attempts"]),
        failed: await rowsOf("failed_jobs", ["job", "failure_kind", "error_class", "attempts"]),
    };
}

/**
 * How many links and codes someone could have been sent for the user:
 * their reset and first-password links, their magic links, and their
 * rows of the verification codes table that hold a code.
 */
async function secretsMadeFor(userId: unknown): Promise<number>
{
    const result = await harness.adminExecute(
        `select (select count(*) from ${harness.qualifiedName("reset_tokens")} where user_id::text = $1)`
        + ` + (select count(*) from ${harness.qualifiedName("magic_login_links")} where user_id::text = $1)`
        + ` + (select count(*) from ${harness.qualifiedName("email_verification_codes")} where user_id::text = $1 and code_hash is not null)`
        + " as secrets_made",
        [String(userId)]
    );

    return Number(result.rows[0]?.["secrets_made"]);
}

/** The user's rows of the verification codes table, as a case compares what a refused or cancelled send left. */
async function codeRowsOf(userId: unknown): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    const result = await harness.adminExecute(
        "select purpose, email::text as email, code_hash is not null as holds_a_code, expires_at is not null as has_an_expiry,"
        + " send_failed_at is not null as records_a_failed_send"
        + ` from ${harness.qualifiedName("email_verification_codes")} where user_id::text = $1 order by created_at`,
        [String(userId)]
    );

    return result.rows;
}

/** What an auth email carries that a person could use. */
function secretCarriedBy(mail: ReadAuthMail): CarriedSecret
{
    if (mail.token !== null && AuthLinkTokenFormat.hashOfCandidate(mail.token) !== null)
    {
        return "a link with a token";
    }

    if (mail.code !== null && /^\S{4}-\S{4}$/u.test(mail.code) && VerificationCodeFormat.readTyped(mail.code) !== null)
    {
        return "a code of two groups of four";
    }

    return "neither";
}

/** Every mail the local mail server has accepted, read as auth email. */
function authMailsReceivedBy(server: LocalSmtpServer): readonly ReadAuthMail[]
{
    return server.mails.map((mail) => AuthMailReading.ofReceived(mail));
}

/** The names of the auth events the process `pid` dispatched, in order. */
function eventNamesDispatchedBy(app: ComposedAuthLiveApp, pid: number): readonly string[]
{
    return AuthLiveApp.eventsIn(app.eventsFile).filter((event) => event.pid === pid).map((event) => event.name);
}

/** The records a worker logged at `level` (`error`, `debug`) on `channel`, in order. */
function workerRecordsOf(worker: SubprocessApp, channel: string, level: string): ReturnType<typeof QueueLiveApp.logLinesOf>
{
    return QueueLiveApp.logLinesOf(worker).filter((line) => line.channel === channel && line.level === level);
}

/**
 * Asks for an email with `askFor` while the local mail server is set
 * to refuse the next message, then runs one worker, which tries to send
 * it. Hands back what was asked, the worker, and the user's row as it
 * stood before the worker ran.
 */
async function refusedInAWorker(caseName: string, askFor: EmailAsker): Promise<RefusedSend>
{
    const fixture = await servedWithQueuedMail(caseName);
    const asked = await askFor(fixture);
    const userRowBefore = await fixture.store.userByEmail(asked.accountAddress);

    fixture.server.refuseNextMessage();

    const worker = await QueueLiveApp.runWorkerUntilItExits(fixture.app.composedRoot, QueueLiveApp.ONE_JOB_THEN_EXIT);

    return { fixture: fixture, asked: asked, worker: worker, userRowBefore: userRowBefore };
}

/** The client signed in as the user an email was asked for, which a case that reads a page needs. */
function signedInClientOf(asked: AskedForEmail): SignedInLiveClient
{
    if (asked.client === null)
    {
        throw new Error(`The email for ${asked.accountAddress} was not asked for by a signed-in visitor.`);
    }

    return asked.client;
}

/** What the verification page reads of the signed-in user's code. */
async function verificationCodeStatusOf(client: SignedInLiveClient): Promise<unknown>
{
    return answerOf(await client.send("GET", "/mail-probe/verification")).body;
}

/** What the account page reads of the signed-in user's waiting change of address. */
async function pendingEmailChangeOf(client: SignedInLiveClient): Promise<unknown>
{
    return answerOf(await client.send("GET", "/mail-probe/email-change")).body;
}

/** What a reset link the mail server refused left: how many links and codes the user holds. */
async function whatARefusedResetLinkLeft(asked: AskedForEmail): Promise<unknown>
{
    return { linksAndCodes: await secretsMadeFor(asked.userId) };
}

/** What a verification code the mail server refused left: what the verification page reads, and the user's rows of the codes table. */
async function whatARefusedVerificationCodeLeft(asked: AskedForEmail): Promise<unknown>
{
    return { page: await verificationCodeStatusOf(signedInClientOf(asked)), rows: await codeRowsOf(asked.userId) };
}

/** What a change of address whose code the mail server refused left: what the account page reads, and the user's rows of the codes table. */
async function whatARefusedEmailChangeLeft(asked: AskedForEmail): Promise<unknown>
{
    return { page: await pendingEmailChangeOf(signedInClientOf(asked)), rows: await codeRowsOf(asked.userId) };
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

// A fresh schema for each case also clears the schedule's record, so the
// first worker of each case records the hourly prune's schedule afresh,
// rather than finding a run missed since an earlier case's workers
// stopped and queueing it.
beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.resetOwnSchemas();
});

afterAll(async () =>
{
    await harness.stop();
});

describe("Auth email queued on the database connection, as real workers send it", () =>
{
    // Registered first, so a worker serving from a composed root is killed
    // before LiveApp's teardown removes the root.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    describe("each email, sent once", () =>
    {
        // The job is all the queue's tables ever hold of an auth email, so
        // it must hold nothing a person could use, and the worker that
        // sends the email makes its link or code.
        liveTest.each([
            ["a password reset link", AuthMailKind.PasswordReset, askForResetLink, ANSWERED_WITH_NO_CONTENT, "a link with a token", ["PasswordResetRequestedEvent"]],
            ["a first-password link", AuthMailKind.FirstPassword, askForFirstPasswordLink, { outcome: "requested" }, "a link with a token", []],
            ["a magic link", AuthMailKind.MagicLink, askForMagicLink, ANSWERED_WITH_NO_CONTENT, "a link with a token", []],
            ["an email verification code", AuthMailKind.EmailVerification, askForVerificationCode, ANSWERED_REQUESTED, "a code of two groups of four", []],
            ["the code for a change of address", AuthMailKind.EmailChangeCode, askForEmailChangeCode, ANSWERED_REQUESTED, "a code of two groups of four", []],
        ] as const)("%s is queued as one job that holds which email and the user's id and nothing else, with nothing made for it yet, and one worker makes it and sends it once, to the address it is for", async (_label, kind, askFor, expectedAnswer, expectedSecret, expectedWorkerEvents) =>
        {
            const fixture = await servedWithQueuedMail(`each-${kind}`);
            const asked = await askFor(fixture);

            expect(asked.answer).toEqual(expectedAnswer);
            expect(await jobTables()).toEqual({
                waiting: [QueuedAuthMailJobs.waitingRowOf({ kind: kind, userId: asked.userId })],
                finished: [],
                failed: [],
            });
            expect(await secretsMadeFor(asked.userId)).toBe(0);
            expect(fixture.server.mails).toEqual([]);

            const worker = await QueueLiveApp.runWorkerUntilItExits(fixture.app.composedRoot, QueueLiveApp.ONE_JOB_THEN_EXIT);
            const received = authMailsReceivedBy(fixture.server);

            expect(received.map((mail) => [mail.to, mail.kind, secretCarriedBy(mail)])).toEqual([[asked.recipient, kind, expectedSecret]]);
            expect(await secretsMadeFor(asked.userId)).toBe(1);
            expect(await jobTables()).toEqual({ waiting: [], finished: [{ job: QueuedAuthMailJobs.SEND_AUTH_MAIL_JOB_KEY, attempts: 1 }], failed: [] });
            expect(eventNamesDispatchedBy(fixture.app, worker.pid)).toEqual(expectedWorkerEvents);
        }, WORKER_CASE_TIMEOUT_MS);

        // The notice goes to an address the user's row no longer holds, so
        // its job is the one that carries addresses.
        liveTest("the notice of a changed address is queued as one job that holds the two addresses and the time of the change, and a worker sends it once, to the address the account had", async () =>
        {
            const fixture = await servedWithQueuedMail("notice");
            const { client, userId } = await verifiedUserSignedIn(fixture, "ada@example.test");

            await client.send("POST", "/mail-probe/email-change", { json: { email: "ada.new@example.test", currentPassword: PASSWORD } });
            await QueueLiveApp.runWorkerUntilItExits(fixture.app.composedRoot, QueueLiveApp.ONE_JOB_THEN_EXIT);

            const [codeMail] = authMailsReceivedBy(fixture.server);
            const confirmedFromMs = Date.now();
            const confirmed = await client.send("POST", "/mail-probe/email-change/confirm", { json: { code: codeMail?.code } });
            const confirmedByMs = Date.now();
            const waitingNotices = (await jobTables()).waiting;
            const changedAtMs = Number((waitingNotices[0]?.["payload"] as Readonly<Record<string, unknown>> | undefined)?.["changedAtMs"]);

            expect(answerOf(confirmed)).toEqual({ status: 200, body: { user: { id: String(userId), email: "ada.new@example.test" } } });
            expect(waitingNotices).toEqual([
                QueuedAuthMailJobs.waitingRowOf({
                    kind: AuthMailKind.EmailChangeNotice,
                    userId: userId,
                    previousEmail: "ada@example.test",
                    newEmail: "ada.new@example.test",
                    changedAtMs: changedAtMs,
                }),
            ]);
            expect(changedAtMs >= confirmedFromMs && changedAtMs <= confirmedByMs).toBe(true);

            await QueueLiveApp.runWorkerUntilItExits(fixture.app.composedRoot, QueueLiveApp.ONE_JOB_THEN_EXIT);

            const notices = authMailsReceivedBy(fixture.server).slice(1);

            expect(notices.map((mail) => [mail.to, mail.kind, mail.newEmail])).toEqual([
                ["ada@example.test", AuthMailKind.EmailChangeNotice, "ada.new@example.test"],
            ]);
            expect(await jobTables()).toEqual({
                waiting: [],
                finished: [{ job: QueuedAuthMailJobs.SEND_AUTH_MAIL_JOB_KEY, attempts: 1 }, { job: QueuedAuthMailJobs.SEND_AUTH_MAIL_JOB_KEY, attempts: 1 }],
                failed: [],
            });
        }, WORKER_CASE_TIMEOUT_MS);
    });

    describe("what a page reads before a worker has run, and once it has", () =>
    {
        liveTest("a verification code has no state while its job waits, since there is no code yet, and reads as usable once a worker has mailed it", async () =>
        {
            const fixture = await servedWithQueuedMail("verification-state");
            const asked = await askForVerificationCode(fixture);
            const client = signedInClientOf(asked);

            expect(asked.answer).toEqual(ANSWERED_REQUESTED);
            expect(await verificationCodeStatusOf(client)).toEqual({ status: null });
            expect(await codeRowsOf(asked.userId)).toEqual([]);

            await QueueLiveApp.runWorkerUntilItExits(fixture.app.composedRoot, QueueLiveApp.ONE_JOB_THEN_EXIT);

            expect(authMailsReceivedBy(fixture.server).map((mail) => mail.kind)).toEqual([AuthMailKind.EmailVerification]);
            expect(await verificationCodeStatusOf(client)).toEqual({ status: { codeState: "usable", codeExpiresAtMs: expect.any(Number) } });
        }, WORKER_CASE_TIMEOUT_MS);

        liveTest("a change of address reads as being sent, with no expiry, while its code's job waits, and as usable once a worker has mailed the code", async () =>
        {
            const fixture = await servedWithQueuedMail("change-state");
            const asked = await askForEmailChangeCode(fixture);
            const client = signedInClientOf(asked);

            expect(await pendingEmailChangeOf(client)).toEqual({
                pending: { email: "ada.new@example.test", codeState: "being-sent", codeExpiresAtMs: null },
            });

            await QueueLiveApp.runWorkerUntilItExits(fixture.app.composedRoot, QueueLiveApp.ONE_JOB_THEN_EXIT);

            expect(await pendingEmailChangeOf(client)).toEqual({
                pending: { email: "ada.new@example.test", codeState: "usable", codeExpiresAtMs: expect.any(Number) },
            });
        }, WORKER_CASE_TIMEOUT_MS);
    });

    describe("a send the mail server refuses in a worker", () =>
    {
        // An auth email is never sent twice, so a refused send is not tried
        // again: the person asks for another.
        liveTest.each([
            ["a password reset link", AuthMailKind.PasswordReset, askForResetLink, ANSWERED_WITH_NO_CONTENT, "so the link made for it was deleted"],
            ["an email verification code", AuthMailKind.EmailVerification, askForVerificationCode, ANSWERED_REQUESTED, "so the verification code it was for is kept as one that could not be sent"],
            ["the code for a change of address", AuthMailKind.EmailChangeCode, askForEmailChangeCode, ANSWERED_REQUESTED, "so the change of email address it was for is kept as one whose code could not be sent"],
        ] as const)("%s: the call had answered as for any send, the job ends in the failed jobs table after its one attempt and is not run again, and the worker logs which email, why, and what became of it", async (_label, kind, askFor, expectedAnswer, whatWasUndone) =>
        {
            const { fixture, asked, worker } = await refusedInAWorker(`refused-${kind}`, askFor);
            const errorRecords = workerRecordsOf(worker, "Queue", "error");

            expect(asked.answer).toEqual(expectedAnswer);
            expect(fixture.server.mails).toEqual([]);
            expect(await jobTables()).toEqual({
                waiting: [],
                finished: [],
                failed: [{ job: QueuedAuthMailJobs.SEND_AUTH_MAIL_JOB_KEY, failure_kind: "failed", error_class: "AuthMailNotSentError", attempts: 1 }],
            });
            expect(errorRecords.map((record) => record.message.slice(0, record.message.indexOf(": ")))).toEqual([
                "Job 'SendAuthMailJob' failed on its last attempt, 1 of 1, so it will not be retried",
            ]);
            expect(errorRecords[0]?.message).toContain(`The ${kind} email could not be sent, ${whatWasUndone}`);
            expect(errorRecords[0]?.message).toContain(LOCAL_SERVER_REFUSAL);
        }, WORKER_CASE_TIMEOUT_MS);

        liveTest.each([
            [
                "a password reset link leaves no link the person could have been sent",
                "left-reset-link",
                askForResetLink,
                whatARefusedResetLinkLeft,
                { linksAndCodes: 0 },
            ],
            [
                "an email verification code is kept with no code and the time of the failure, which the verification page reads as `send-failed`",
                "left-verification-code",
                askForVerificationCode,
                whatARefusedVerificationCodeLeft,
                {
                    page: { status: { codeState: "send-failed", codeExpiresAtMs: null } },
                    rows: [{ purpose: "verify-current-address", email: "ada@example.test", holds_a_code: false, has_an_expiry: false, records_a_failed_send: true }],
                },
            ],
            [
                "a change of address does not vanish: it is kept with its address, no code and the time of the failure, which the account page reads as `send-failed`",
                "left-email-change",
                askForEmailChangeCode,
                whatARefusedEmailChangeLeft,
                {
                    page: { pending: { email: "ada.new@example.test", codeState: "send-failed", codeExpiresAtMs: null } },
                    rows: [{ purpose: "prove-new-address", email: "ada.new@example.test", holds_a_code: false, has_an_expiry: false, records_a_failed_send: true }],
                },
            ],
        ] as const)("%s, and the user's row is as it was", async (_label, caseName, askFor, readWhatIsLeft, expectedLeft) =>
        {
            const { fixture, asked, userRowBefore } = await refusedInAWorker(caseName, askFor);

            expect(await readWhatIsLeft(asked)).toEqual(expectedLeft);
            expect(userRowBefore).not.toBeNull();
            expect(await fixture.store.userByEmail(asked.accountAddress)).toEqual(userRowBefore);
        }, WORKER_CASE_TIMEOUT_MS);

        liveTest("a change of address whose code a worker could not send can have it sent again at once, without the password: a worker mails it to the same address, and it confirms the change", async () =>
        {
            const { fixture, asked } = await refusedInAWorker("refused-then-resent", askForEmailChangeCode);
            const client = signedInClientOf(asked);

            const resent = await client.send("POST", "/mail-probe/email-change/resend");

            await QueueLiveApp.runWorkerUntilItExits(fixture.app.composedRoot, QueueLiveApp.ONE_JOB_THEN_EXIT);

            const [resentMail] = authMailsReceivedBy(fixture.server);
            const confirmed = await client.send("POST", "/mail-probe/email-change/confirm", { json: { code: resentMail?.code } });

            expect(answerOf(resent)).toEqual(ANSWERED_REQUESTED);
            expect(resentMail === undefined ? null : [resentMail.to, resentMail.kind]).toEqual(["ada.new@example.test", AuthMailKind.EmailChangeCode]);
            expect(answerOf(confirmed)).toEqual({ status: 200, body: { user: { id: String(asked.userId), email: "ada.new@example.test" } } });
        }, WORKER_CASE_TIMEOUT_MS);
    });

    describe("a change of address cancelled while its code's job is queued", () =>
    {
        liveTest("cancelled before a worker runs the job: the worker sends nothing and says why at debug level with no address, nothing waits, and what is left holds no address and no code", async () =>
        {
            const fixture = await servedWithQueuedMail("cancel-before-worker");
            const asked = await askForEmailChangeCode(fixture);
            const client = signedInClientOf(asked);

            const cancelled = await client.send("POST", "/mail-probe/email-change/cancel");
            const worker = await QueueLiveApp.runWorkerUntilItExits(fixture.app.composedRoot, QueueLiveApp.ONE_JOB_THEN_EXIT);
            const notSentRecords = workerRecordsOf(worker, "Auth", "debug");

            expect(answerOf(cancelled)).toEqual(ANSWERED_WITH_NO_CONTENT);
            expect(fixture.server.mails).toEqual([]);
            expect(await jobTables()).toEqual({ waiting: [], finished: [{ job: QueuedAuthMailJobs.SEND_AUTH_MAIL_JOB_KEY, attempts: 1 }], failed: [] });
            expect(notSentRecords.map((record) => record.context)).toEqual([
                { mailKind: AuthMailKind.EmailChangeCode, userId: asked.userId, reason: "no-change-waiting" },
            ]);
            expect(await pendingEmailChangeOf(client)).toEqual({ pending: null });
            expect(await codeRowsOf(asked.userId)).toEqual([
                { purpose: "cancelled-address-change", email: null, holds_a_code: false, has_an_expiry: false, records_a_failed_send: false },
            ]);
        }, WORKER_CASE_TIMEOUT_MS);

        liveTest("cancelled after a worker mailed the code: the code that was mailed confirms nothing, the account keeps its address, and what is left holds no address and no code", async () =>
        {
            const fixture = await servedWithQueuedMail("cancel-after-worker");
            const asked = await askForEmailChangeCode(fixture);
            const client = signedInClientOf(asked);

            await QueueLiveApp.runWorkerUntilItExits(fixture.app.composedRoot, QueueLiveApp.ONE_JOB_THEN_EXIT);

            const [mailedCode] = authMailsReceivedBy(fixture.server);
            const cancelled = await client.send("POST", "/mail-probe/email-change/cancel");
            const confirmed = await client.send("POST", "/mail-probe/email-change/confirm", { json: { code: mailedCode?.code } });

            expect(mailedCode?.kind).toBe(AuthMailKind.EmailChangeCode);
            expect(answerOf(cancelled)).toEqual(ANSWERED_WITH_NO_CONTENT);
            expect(confirmed.status).toBe(422);
            expect((JSON.parse(confirmed.body) as { readonly errors: unknown }).errors)
                .toEqual({ code: [InvalidVerificationCodeException.NEW_CODE_NEEDED_MESSAGE] });
            expect(answerOf(await client.send("GET", "/me")).body).toEqual({ user: { id: String(asked.userId), email: "ada@example.test" } });
            expect(await pendingEmailChangeOf(client)).toEqual({ pending: null });
            expect(await codeRowsOf(asked.userId)).toEqual([
                { purpose: "cancelled-address-change", email: null, holds_a_code: false, has_an_expiry: false, records_a_failed_send: false },
            ]);
        }, WORKER_CASE_TIMEOUT_MS);
    });
});
