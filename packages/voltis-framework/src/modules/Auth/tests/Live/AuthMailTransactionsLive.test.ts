import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { EmailVerification } from "@voltis/modules/Auth/EmailVerification";
import { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import { MagicLinks } from "@voltis/modules/Auth/MagicLinks";
import { Passwords } from "@voltis/modules/Auth/Passwords";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import type { DatabaseTransaction } from "@voltis/modules/Database/Transactions/DatabaseTransaction";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import type { ComposedAuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { AuthMailReading } from "@voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { QueuedAuthMailJobs } from "@voltis/modules/Testing/Internal/Auth/QueuedAuthMailJobs";
import type { QueuedAuthMailJob } from "@voltis/modules/Testing/Internal/Auth/QueuedAuthMailJobs";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { RolledBackTransaction } from "@voltis/modules/Testing/Internal/Database/RolledBackTransaction";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/**
 * A queued auth email asked for inside a database transaction, on real
 * Postgres, with the transactions around the call deciding its fate.
 * Auth hands the email to the queue as the framework's job, so it
 * follows the queue's own contract: on the connection the queue writes
 * through, `primary`, the job's row is written in the transaction and a
 * rollback takes it back; on `secondary`, a second connection to the
 * same database, which the queue cannot join, the job is stored only
 * once that transaction's COMMIT stands; and on the `sync` connection,
 * whose job runs at the COMMIT, a rollback drops it before anything is
 * sent. An email exists only if every transaction around the call
 * stands, so a rolled-back sign-up or change never mails anyone.
 *
 * Each case asks for the email in the app booted in this process, reads
 * the jobs table through the harness's own connection, as another
 * connection sees it, unless it reads what a transaction's own session
 * sees, and shows a mail was or was not sent with a real worker and a
 * mail server on the machine.
 *
 * Runs only under the open gate (`bun run test:auth:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_mail_transactions" });

/** The database connection the `database` queue connection writes through, whose transaction a job joins. */
const QUEUE_CONNECTION: string = QueueLiveApp.QUEUE_DATABASE_CONNECTION;

/** A second connection to the same database, whose transaction the queue cannot join. */
const OTHER_CONNECTION: string = "secondary";

/** Room for a case's boot, its worker's start and exit, and its own reads. */
const WORKER_AND_READS_MS: number = 60_000;

/** The time a case with a spawned worker may take: the wait for the turn of the hour at its longest, and the case's own work. */
const WORKER_CASE_TIMEOUT_MS: number = QueueLiveApp.LONGEST_HOUR_TURN_WAIT_MS + WORKER_AND_READS_MS;

/** The time a case that spawns no worker may take: its boot and its own reads. */
const IN_PROCESS_CASE_TIMEOUT_MS: number = 30_000;

/** The auth live app booted in this process, what a case opens its transactions through, and the mail server it sends to. */
type BootedAuthMailApp = {
    readonly app: ComposedAuthLiveApp;
    readonly database: DatabaseManager;
    readonly server: LocalSmtpServer;
};

/** A call that asks for an auth email for the account with an address. */
type EmailAsker = (address: string) => Promise<void>;

/**
 * The auth live app booted in this process, with each auth email queued
 * on the database connection, or on `sync` with `sendsOnSync`, the
 * database connections `primary` and `secondary`, and a local mail
 * server as its mailer.
 */
async function bootWithQueuedMail(caseName: string, options: { readonly sendsOnSync?: boolean } = {}): Promise<BootedAuthMailApp>
{
    const server = await LocalSmtpServer.start();
    const applicationName = `voltis-live-auth-tx-${caseName}`;
    const { app, application } = await AuthLiveApp.boot(harness, {
        applicationName: applicationName,
        mailer: server.mailerConfig(),
        queuesMail: true,
        extraOverrides: {
            ...QueueLiveApp.databaseConfigOverride(harness, applicationName, [OTHER_CONNECTION]),
            ...(options.sendsOnSync === true
                ? { "config/auth.ts": { copyFrom: LiveApp.overridePath("config/auth-queued-sync.ts", AuthLiveApp.OVERRIDES_BASE) } }
                : {}),
        },
    });

    return { app: app, database: await application.container.resolve(DatabaseManager), server: server };
}

/** Every job of the application's own queues the jobs table holds, as another connection sees it. */
async function queuedAuthEmails(): Promise<readonly QueuedAuthMailJob[]>
{
    const rows = await QueueLiveApp.applicationRowsOf(harness, "jobs", { columns: ["job", "payload"], orderBy: "created_at, id" });

    return rows.map((row) => ({ job: String(row["job"]), payload: row["payload"] as Readonly<Record<string, unknown>> }));
}

/** Every job of the application's own queues a transaction's own session sees in the jobs table. */
async function queuedAuthEmailsSeenBy(transaction: DatabaseTransaction): Promise<readonly QueuedAuthMailJob[]>
{
    const rows = await transaction.select(
        `select job, payload from ${harness.qualifiedName("jobs")} where queue <> $1 order by created_at, id`,
        [QueueValueDomain.INTERNAL_QUEUE_NAME]
    );

    return rows.map((row) => ({ job: String(row["job"]), payload: row["payload"] as Readonly<Record<string, unknown>> }));
}

/** Each mail the local mail server has accepted, as the address it went to and the kind of auth email it is. */
function mailsReceivedBy(server: LocalSmtpServer): readonly (readonly [string, string])[]
{
    return server.mails.map((mail) => AuthMailReading.ofReceived(mail)).map((mail) => [mail.to, mail.kind] as const);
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
// first worker of each case records the hourly prune's schedule afresh.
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

describe("A queued auth email asked for inside a transaction — it stands or falls with the transaction", () =>
{
    // Registered first, so a worker serving from a composed root is killed
    // before LiveApp's teardown removes the root.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    describe("inside a transaction on the connection the queue writes through, which the job joins", () =>
    {
        liveTest("the job's row is written in that transaction: its own session sees the row, and another connection sees it only once the COMMIT stands", async () =>
        {
            const booted = await bootWithQueuedMail("joined");
            const adaId = await AuthLiveApp.createUser({ email: "ada@example.test", password: null, emailVerified: false });

            const seenInside = await booted.database.connection(QUEUE_CONNECTION).transaction(async (transaction) =>
            {
                await Passwords.sendResetLink("ada@example.test");

                return { bySession: await queuedAuthEmailsSeenBy(transaction), byAnotherConnection: await queuedAuthEmails() };
            });

            expect(seenInside).toEqual({ bySession: [QueuedAuthMailJobs.jobOf(AuthMailKind.PasswordReset, adaId)], byAnotherConnection: [] });
            expect(await queuedAuthEmails()).toEqual([QueuedAuthMailJobs.jobOf(AuthMailKind.PasswordReset, adaId)]);
        }, IN_PROCESS_CASE_TIMEOUT_MS);

        // A sign-up that rolls back after asking for its verification code,
        // or a request that fails after asking for a link, must leave no
        // email behind for a worker to send.
        liveTest.each([
            ["Passwords.sendResetLink()", AuthMailKind.PasswordReset, false, async (address: string) => await Passwords.sendResetLink(address)],
            ["MagicLinks.send()", AuthMailKind.MagicLink, true, async (address: string) => await MagicLinks.send(address)],
            ["EmailVerification.send()", AuthMailKind.EmailVerification, false, async (address: string) =>
            {
                await EmailVerification.send(await AuthLiveApp.userWithAddress(address));
            }],
        ] as const satisfies readonly (readonly [string, AuthMailKind, boolean, EmailAsker])[])("%s inside such a transaction that rolls back: the job written inside it never exists, so a worker sends only the email asked for after it", async (_call, kind, needsVerifiedAddress, askFor) =>
        {
            await QueueLiveApp.waitUntilClearOfTheHourTurn();

            const booted = await bootWithQueuedMail(`rollback-${kind}`);
            const adaId = await AuthLiveApp.createUser({ email: "ada@example.test", password: null, emailVerified: needsVerifiedAddress });

            await AuthLiveApp.createUser({ email: "bob@example.test", password: null, emailVerified: needsVerifiedAddress });

            const seenInside = await RolledBackTransaction.run(booted.database, QUEUE_CONNECTION, async (transaction) =>
            {
                await askFor("ada@example.test");

                return await queuedAuthEmailsSeenBy(transaction);
            });

            expect(seenInside).toEqual([QueuedAuthMailJobs.jobOf(kind, adaId)]);
            expect(await queuedAuthEmails()).toEqual([]);

            await askFor("bob@example.test");
            await QueueLiveApp.runWorkerUntilItExits(booted.app.composedRoot, QueueLiveApp.ONE_JOB_THEN_EXIT);

            expect(mailsReceivedBy(booted.server)).toEqual([["bob@example.test", kind]]);
            expect(await queuedAuthEmails()).toEqual([]);
        }, WORKER_CASE_TIMEOUT_MS);
    });

    describe("inside a transaction on another connection, which the queue cannot join", () =>
    {
        liveTest("the job is held until that transaction's COMMIT, so neither its session nor another connection sees it inside, and once the COMMIT stands it is stored and a worker sends the email", async () =>
        {
            await QueueLiveApp.waitUntilClearOfTheHourTurn();

            const booted = await bootWithQueuedMail("held-committed");
            const adaId = await AuthLiveApp.createUser({ email: "ada@example.test", password: null, emailVerified: false });

            const seenInside = await booted.database.connection(OTHER_CONNECTION).transaction(async (transaction) =>
            {
                await Passwords.sendResetLink("ada@example.test");

                return { bySession: await queuedAuthEmailsSeenBy(transaction), byAnotherConnection: await queuedAuthEmails() };
            });

            expect(seenInside).toEqual({ bySession: [], byAnotherConnection: [] });
            expect(await queuedAuthEmails()).toEqual([QueuedAuthMailJobs.jobOf(AuthMailKind.PasswordReset, adaId)]);

            await QueueLiveApp.runWorkerUntilItExits(booted.app.composedRoot, QueueLiveApp.ONE_JOB_THEN_EXIT);

            expect(mailsReceivedBy(booted.server)).toEqual([["ada@example.test", AuthMailKind.PasswordReset]]);
            expect(await queuedAuthEmails()).toEqual([]);
        }, WORKER_CASE_TIMEOUT_MS);

        liveTest("when that transaction rolls back, the job held for its COMMIT is never stored", async () =>
        {
            const booted = await bootWithQueuedMail("held-rolled-back");

            await AuthLiveApp.createUser({ email: "ada@example.test", password: null, emailVerified: false });

            const seenInside = await RolledBackTransaction.run(booted.database, OTHER_CONNECTION, async (transaction) =>
            {
                await Passwords.sendResetLink("ada@example.test");

                return { bySession: await queuedAuthEmailsSeenBy(transaction), byAnotherConnection: await queuedAuthEmails() };
            });

            expect(seenInside).toEqual({ bySession: [], byAnotherConnection: [] });
            expect(await queuedAuthEmails()).toEqual([]);
        }, IN_PROCESS_CASE_TIMEOUT_MS);
    });

    describe("on the sync connection, whose job runs at the COMMIT", () =>
    {
        liveTest("inside a transaction that rolls back, the job is dropped with it, so nothing is ever sent or made, while a reset link asked for after it, outside any transaction, is sent at once", async () =>
        {
            const booted = await bootWithQueuedMail("sync-rolled-back", { sendsOnSync: true });
            await AuthLiveApp.createUser({ email: "ada@example.test", password: null, emailVerified: false });

            const bobId = await AuthLiveApp.createUser({ email: "bob@example.test", password: null, emailVerified: false });

            await RolledBackTransaction.run(booted.database, QUEUE_CONNECTION, async () =>
            {
                await Passwords.sendResetLink("ada@example.test");
            });

            expect(booted.server.mails).toEqual([]);

            await Passwords.sendResetLink("bob@example.test");

            const resetsRequested = AuthLiveApp.eventsIn(booted.app.eventsFile)
                .filter((event) => event.name === "PasswordResetRequestedEvent")
                .map((event) => String(event.fields["userId"]));
            const linkOwners = await harness.adminExecute(`select user_id::text as user_id from ${harness.qualifiedName("reset_tokens")}`);

            expect(mailsReceivedBy(booted.server)).toEqual([["bob@example.test", AuthMailKind.PasswordReset]]);
            expect(resetsRequested).toEqual([String(bobId)]);
            expect(linkOwners.rows.map((row) => row["user_id"])).toEqual([String(bobId)]);
            expect(await queuedAuthEmails()).toEqual([]);
        }, IN_PROCESS_CASE_TIMEOUT_MS);
    });
});
