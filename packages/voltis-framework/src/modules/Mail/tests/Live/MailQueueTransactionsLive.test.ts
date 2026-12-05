import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import type { DatabaseTransaction } from "@voltis/modules/Database/Transactions/DatabaseTransaction";
import type { MailManager } from "@voltis/modules/Mail/MailManager";
import type { MailClass } from "@voltis/modules/Mail/Types/MailClass";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { MailLiveApp } from "@voltis/modules/Testing/Internal/Mail/MailLiveApp";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/**
 * A mail queued with `queue()` on the database queue connection, on real
 * Postgres, with the transactions around the call deciding its fate. The
 * queue's database connection `database` writes through the database
 * connection `primary`, so a transaction on `primary` is joined, and one
 * on `archive`, which reaches the same database under the test file's schema,
 * is waited for. A mail exists only if every transaction around the call
 * stands. What is stored is the mail class and its props, never the email
 * they make.
 *
 * Every row is read through the harness's own connection, as another
 * connection sees the jobs table, unless a case reads what a
 * transaction's own session sees. No worker runs, so every mail stays in
 * the jobs table and none reaches the local mail server, which is there
 * so the app has a mailer.
 *
 * Runs only under the open gate (`bun run test:mail:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "mail_queue_transactions" });

/** The key the jobs table holds for the framework job that carries a mail of one attempt. */
const DELIVER_ONCE_JOB_KEY: string = "voltis#DeliverQueuedMailOnceJob";

/** The columns a case reads of a mail's row: the note it was queued with, and where and as what it is stored. */
const STORED_MAIL_COLUMNS: readonly string[] = ["payload #>> '{mail,props,note}' as note", "queue", "kind", "job"];

/** What a case throws from a transaction's callback to roll it back. */
class RollbackRequested extends Error
{
    public constructor()
    {
        super("The case asked for a rollback.");
        this.name = "RollbackRequested";
    }
}

/** A booted mail live app with two database connections, and what a case queues and reads through. */
type BootedMailApp = {
    readonly mail: MailManager;
    readonly database: DatabaseManager;
    readonly server: LocalSmtpServer;
    readonly ProbeMail: MailClass;
};

/** The application's own rows of the jobs table, as a case asserts on them. */
type StoredMailRow = {
    readonly note: string;
    readonly queue: string;
    readonly kind: string;
    readonly job: string;
};

/**
 * The app's `config/database.ts`: `primary`, which the queue writes
 * through, and `archive`, a second connection to the same database, each
 * named for the case in `pg_stat_activity`.
 */
function twoConnectionsDatabaseConfigSource(caseName: string): string
{
    const databaseConfig: DatabaseConfigShape = {
        default: "primary",
        bootCheck: "off",
        connections: {
            primary: harness.connectionConfigEntry({ applicationName: `voltis-live-mail-tx-${caseName}` }),
            archive: harness.connectionConfigEntry({ applicationName: `voltis-live-mail-tx-${caseName}-archive` }),
        },
    };

    return "// Composed over `queue-live-app` as `config/database.ts`, with a second connection beside the queue's.\n"
        + "import type { DatabaseConfigShape } from \"@voltis/modules/Database/Config/DatabaseConfig\";\n\n"
        + `export const databaseConfig: DatabaseConfigShape = ${JSON.stringify(databaseConfig, null, 4)};\n`;
}

/**
 * The mail live app booted in this process over a local mail server,
 * with the queue's tables installed and emptied, and with `primary` and
 * `archive` as its database connections.
 */
async function bootMailApp(caseName: string): Promise<BootedMailApp>
{
    const server = await LocalSmtpServer.start();
    const { app, application, mail } = await MailLiveApp.boot(harness, {
        applicationName: `voltis-live-mail-tx-${caseName}`,
        mailers: { local: server.mailerConfig() },
        extraOverrides: { "config/database.ts": { inlineSource: twoConnectionsDatabaseConfigSource(caseName) } },
    });

    await harness.adminExecuteRaw(
        `truncate ${harness.qualifiedName("jobs")}, ${harness.qualifiedName("failed_jobs")}, ${harness.qualifiedName("finished_jobs")}`
    );

    return {
        mail: mail,
        database: await application.container.resolve(DatabaseManager),
        server: server,
        ProbeMail: await MailLiveApp.mailClass(app.composedRoot, "ProbeMail"),
    };
}

/** Queues the fixture's `ProbeMail` with `note`, which names its row in the jobs table. */
async function queueProbeMail(booted: BootedMailApp, note: string): Promise<void>
{
    await booted.mail.to("ada@example.test").queue(booted.ProbeMail, { note: note });
}

/** Every mail of the application's own queues the jobs table holds, as another connection sees it, by note. */
async function storedMails(): Promise<readonly StoredMailRow[]>
{
    const rows = await QueueLiveApp.applicationRowsOf(harness, "jobs", { columns: STORED_MAIL_COLUMNS, orderBy: "note" });

    return rows.map((row) => ({
        note: String(row["note"]),
        queue: String(row["queue"]),
        kind: String(row["kind"]),
        job: String(row["job"]),
    }));
}

/** The one mail the jobs table holds, as stored: its payload's `mail` part, and the whole payload as text. */
async function onlyStoredPayload(): Promise<{ readonly mail: unknown; readonly payloadText: string }>
{
    const rows = await QueueLiveApp.applicationRowsOf(harness, "jobs", {
        columns: ["payload -> 'mail' as mail", "payload::text as payload_text"],
        orderBy: "id",
    });
    const [onlyRow] = rows;

    if (onlyRow === undefined || rows.length !== 1)
    {
        throw new Error(`Expected one mail in the jobs table, found ${rows.length}.`);
    }

    return { mail: onlyRow["mail"], payloadText: String(onlyRow["payload_text"]) };
}

/** The notes of every mail the jobs table holds, as another connection sees it, sorted. */
async function storedNotes(): Promise<readonly string[]>
{
    return (await storedMails()).map((stored) => stored.note);
}

/** The notes of every mail a transaction's own session sees in the jobs table, sorted. */
async function notesSeenBy(transaction: DatabaseTransaction): Promise<readonly string[]>
{
    const rows = await transaction.select(
        `select payload #>> '{mail,props,note}' as note from ${harness.qualifiedName("jobs")} where queue <> $1 order by note`,
        [QueueValueDomain.INTERNAL_QUEUE_NAME]
    );

    return rows.map((row) => String(row["note"]));
}

/** Runs `work` inside a transaction on `connectionName` that rolls back, and hands back what `work` returned before the rollback. */
async function inRolledBackTransaction<ResultType>(
    database: DatabaseManager,
    connectionName: string,
    work: (transaction: DatabaseTransaction) => Promise<ResultType>
): Promise<ResultType>
{
    const seen: ResultType[] = [];

    await FailureCapture.rejection(
        async () => await database.connection(connectionName).transaction(async (transaction) =>
        {
            seen.push(await work(transaction));

            throw new RollbackRequested();
        }),
        RollbackRequested
    );

    if (seen.length !== 1)
    {
        throw new Error("The rolled-back transaction's work did not run to its end.");
    }

    return seen[0] as ResultType;
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

afterAll(async () =>
{
    await harness.stop();
});

describe("Mail queued on the database connection — where the transactions around the call place it", () =>
{
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    liveTest("with no transaction open, queue() stores the mail at once, as one row of the framework's job that runs once, on the application's default queue", async () =>
    {
        const booted = await bootMailApp("none");

        await queueProbeMail(booted, "stored now");

        expect(await storedMails()).toEqual([
            { note: "stored now", queue: "default", kind: "framework", job: DELIVER_ONCE_JOB_KEY },
        ]);
        expect(booted.server.mails).toEqual([]);
    }, 30_000);

    // A worker builds the mail when it sends it, so the queue's tables
    // never hold the email's text, or a signed link a mail view made.
    liveTest("the stored mail is the mail class, by the key the container finds it again by and its name, with its props, and none of the subject or text the class makes", async () =>
    {
        const booted = await bootMailApp("stored-class");

        await queueProbeMail(booted, "kept as props");

        const stored = await onlyStoredPayload();

        expect(stored.mail).toEqual({
            kind: "class",
            classKey: "modules/MailProbe/Application/Mail/ProbeMail.ts#ProbeMail",
            className: "ProbeMail",
            props: { note: "kept as props" },
        });
        expect(stored.payloadText).not.toContain("probe kept as props");
        expect(stored.payloadText).not.toContain("body of kept as props");
    }, 30_000);

    liveTest("inside a transaction on the queue's own connection, the mail's row is written in that transaction: its session sees the row, another connection does not until the COMMIT", async () =>
    {
        const booted = await bootMailApp("joined");

        const seenInside = await booted.database.connection("primary").transaction(async (transaction) =>
        {
            await queueProbeMail(booted, "joined");

            return { bySession: await notesSeenBy(transaction), byAnotherConnection: await storedNotes() };
        });

        expect(seenInside).toEqual({ bySession: ["joined"], byAnotherConnection: [] });
        expect(await storedNotes()).toEqual(["joined"]);
    }, 30_000);

    liveTest("when the transaction on the queue's own connection rolls back, the mail never exists, though its row had been written inside it", async () =>
    {
        const booted = await bootMailApp("joined-rolled-back");

        const seenInside = await inRolledBackTransaction(booted.database, "primary", async (transaction) =>
        {
            await queueProbeMail(booted, "rolled back");

            return await notesSeenBy(transaction);
        });

        expect(seenInside).toEqual(["rolled back"]);
        expect(await storedNotes()).toEqual([]);
    }, 30_000);

    liveTest.each([
        ["it is stored once that COMMIT stands", true, ["after the COMMIT"]],
        ["it is never stored, since that transaction rolls back", false, []],
    ] as const)("inside a transaction on another connection, which the queue cannot join, the mail is held until that COMMIT, so none exists inside the transaction, and %s", async (_label, commits, expectedNotes) =>
    {
        const booted = await bootMailApp(commits ? "held-committed" : "held-rolled-back");
        const queueInside = async (transaction: DatabaseTransaction): Promise<{ readonly bySession: readonly string[]; readonly byAnotherConnection: readonly string[] }> =>
        {
            await queueProbeMail(booted, "after the COMMIT");

            return { bySession: await notesSeenBy(transaction), byAnotherConnection: await storedNotes() };
        };

        const seenInside = commits
            ? await booted.database.connection("archive").transaction(queueInside)
            : await inRolledBackTransaction(booted.database, "archive", queueInside);

        expect(seenInside).toEqual({ bySession: [], byAnotherConnection: [] });
        expect(await storedNotes()).toEqual(expectedNotes);
    }, 30_000);
});
