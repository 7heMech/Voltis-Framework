import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { Clock } from "#voltis/modules/DateTime/Clock";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import { resetBoundClock } from "#voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { JobTimedOutError } from "#voltis/modules/Job/Errors/JobTimedOutError";
import { JobWorkerLostError } from "#voltis/modules/Job/Errors/JobWorkerLostError";
import { FrameworkJobRegistry } from "#voltis/modules/Job/FrameworkJobRegistry";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import type { MailHistoryConfig } from "#voltis/modules/Mail/Config/MailConfig";
import { MailContentError } from "#voltis/modules/Mail/Errors/MailContentError";
import { MailHistoryTableMissingError } from "#voltis/modules/Mail/Errors/MailHistoryTableMissingError";
import { MailInTransactionError } from "#voltis/modules/Mail/Errors/MailInTransactionError";
import { MailTransportError } from "#voltis/modules/Mail/Errors/MailTransportError";
import { UnknownMailerError } from "#voltis/modules/Mail/Errors/UnknownMailerError";
import { PruneMailHistoryJob } from "#voltis/modules/Mail/FrameworkJobs/PruneMailHistoryJob";
import { MailManager } from "#voltis/modules/Mail/MailManager";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScannedFixtureTree } from "#voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { FakeDatabase } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import type { FakeDatabaseOptions } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import { JobKernelHarness } from "#voltis/modules/Testing/Internal/Job/JobKernelHarness";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { installCapturingLogger, recordsCapturedOnChannel } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { MailTestWiring } from "#voltis/modules/Testing/Internal/Mail/MailTestWiring";
import type { MailTestWiringOptions } from "#voltis/modules/Testing/Internal/Mail/MailTestWiring";
import { TestQueuedMails } from "#voltis/modules/Testing/Internal/Mail/TestQueuedMails";
import { QueueingReceiptMail } from "../fixtures/mail-classes-app/modules/Queueing/Application/Mail/QueueingReceiptMail";

/**
 * The mail history: one row for what became of each mail, written by the
 * module itself before the mail's event is dispatched, so a listener can
 * read the row its event is about. A row holds no body. A row that cannot
 * be written never fails the mail it describes: it is logged, and the
 * mail goes on. With the history off, no statement is sent at all.
 *
 * Old rows are deleted a chunk at a time, by the framework's hourly prune
 * or by `mail:prune`, each chunk a statement of its own.
 */

/** The id of the job that carried a queued mail whose failure is reported. */
const QUEUED_JOB_ID: string = "0190f000-0000-7000-8000-000000000002";

const MAIL_CLASSES_APP_PATH: string = fileURLToPath(new URL("../fixtures/mail-classes-app", import.meta.url));

/** The moment the framework clock is frozen at, which each row is recorded at. */
const NOW: Instant = Instant.fromIso("2026-11-25T10:15:30.250Z");

/** How many rows one statement of a prune deletes. */
const PRUNE_CHUNK_SIZE: number = 5_000;

const THIRTY_DAYS_MS: number = 30 * 24 * 60 * 60 * 1000;

const WRITE_FAILURE_MESSAGE: string =
    "A mail's outcome could not be written to the mail history. The mail itself is not affected. If " +
    "the table does not exist, create it with `bun voltis mail:install-table`.";

/** One row the history asked the database to insert, read back by column. */
type HistoryRow = {
    readonly id: string;
    readonly messageId: string;
    readonly mailer: string;
    readonly status: string;
    readonly mailClass: string | null;
    readonly subject: string | null;
    readonly sender: string | null;

    /** The recipients, parsed from the JSON text the statement binds. */
    readonly recipients: unknown;
    readonly attempts: number;
    readonly error: string | null;
    readonly recordedAt: Instant;
};

/** A Mail module with the history configured, over a fake database. */
type HistoryOverFake = {
    readonly wiring: MailTestWiring;
    readonly fakeDatabase: FakeDatabase;
};

let mailClassesTree: ScannedFixtureTree;
let logTransport: CapturingTransport;
let restoreLogger: () => void = () => {};

const fakeDatabases: FakeDatabase[] = [];

/** A fake database the case's teardown releases. */
function newFakeDatabase(options: FakeDatabaseOptions = {}): FakeDatabase
{
    const fakeDatabase = FakeDatabase.create(options);

    fakeDatabases.push(fakeDatabase);

    return fakeDatabase;
}

/** A Mail module whose history is on unless `history` says otherwise, over a fake database built with `databaseOptions`. */
async function historyOverFake(
    history: MailHistoryConfig = {},
    wiringOptions: Omit<MailTestWiringOptions, "database" | "mail"> = {},
    databaseOptions: FakeDatabaseOptions = {}
): Promise<HistoryOverFake>
{
    const fakeDatabase = newFakeDatabase(databaseOptions);
    const wiring = await MailTestWiring.create({
        ...wiringOptions,
        database: fakeDatabase,
        mail: { history: { enabled: true, ...history } },
    });

    return { wiring: wiring, fakeDatabase: fakeDatabase };
}

/** Every row the fake database was asked to insert into the history table `tableName`, in the order they were sent. */
function historyRowsOn(fakeDatabase: FakeDatabase, tableName: string = "mail_history"): readonly HistoryRow[]
{
    const insertPrefix = `insert into "${tableName}" (`;

    return fakeDatabase.statements()
        .filter((statement) => statement.text.startsWith(insertPrefix))
        .map((statement) =>
        {
            const columnList = statement.text.slice(insertPrefix.length, statement.text.indexOf(") values"));
            const columnNames = columnList.split(", ").map((quotedName) => quotedName.slice(1, -1));
            const valuesByColumn = new Map(columnNames.map((columnName, position) => [columnName, statement.parameters[position]]));

            return {
                id: valuesByColumn.get("id") as string,
                messageId: valuesByColumn.get("message_id") as string,
                mailer: valuesByColumn.get("mailer") as string,
                status: valuesByColumn.get("status") as string,
                mailClass: valuesByColumn.get("mail_class") as string | null,
                subject: valuesByColumn.get("subject") as string | null,
                sender: valuesByColumn.get("sender") as string | null,
                recipients: JSON.parse(valuesByColumn.get("recipients") as string) as unknown,
                attempts: valuesByColumn.get("attempts") as number,
                error: valuesByColumn.get("error") as string | null,
                recordedAt: valuesByColumn.get("recorded_at") as Instant,
            };
        });
}

/** The one row the history wrote; fails naming how many it wrote otherwise. */
function onlyHistoryRowOn(fakeDatabase: FakeDatabase, tableName: string = "mail_history"): HistoryRow
{
    const rows = historyRowsOn(fakeDatabase, tableName);

    if (rows.length !== 1)
    {
        throw new Error(`expected exactly one row written to the mail history, but ${rows.length} were`);
    }

    return rows[0] as HistoryRow;
}

/** The delete statements a prune sent, in order, each with the values it bound. */
function pruneDeletesOn(fakeDatabase: FakeDatabase): readonly { readonly text: string; readonly parameters: readonly unknown[] }[]
{
    return fakeDatabase.statements()
        .filter((statement) => statement.text.startsWith("delete from"))
        .map((statement) => ({ text: statement.text, parameters: statement.parameters }));
}

/** Makes each delete on `fakeDatabase` report the next of `deletedCounts`, then none. */
function reportDeletedCounts(fakeDatabase: FakeDatabase, deletedCounts: readonly number[]): void
{
    const remainingDeletedCounts = [...deletedCounts];

    fakeDatabase.answerUnmatchedStatementsWith((statement) =>
    {
        return statement.text.startsWith("delete from")
            ? { rows: [], affectedCount: remainingDeletedCounts.shift() ?? 0 }
            : null;
    });
}

/** Makes every statement on `fakeDatabase` whose text holds `textFragment` fail with `failure`. */
function failStatementsHolding(fakeDatabase: FakeDatabase, textFragment: string, failure: Error): void
{
    fakeDatabase.prepareEachConnection((connection) =>
    {
        connection.scriptFailureFor(textFragment, failure);
    });
}

/** The error Postgres gives for a table that does not exist. */
function missingTableFailure(tableName: string = "mail_history"): QueryExecutionError
{
    return new QueryExecutionError(
        `relation "${tableName}" does not exist`,
        { sqlState: "42P01", sql: `insert into "${tableName}"`, parameterCount: 11 }
    );
}

/** The errors logged on the `Mail` channel so far. */
async function mailChannelErrors(): Promise<readonly { readonly message: string; readonly context: Readonly<Record<string, unknown>> }[]>
{
    return (await recordsCapturedOnChannel(logTransport, "Mail"))
        .filter((record) => record.level === LogLevel.ERROR)
        .map((record) => ({ message: record.message, context: record.context as Readonly<Record<string, unknown>> }));
}

/**
 * Runs the framework's prune job through the job runtime, which finds it
 * by its registered key, over `wiring`'s manager, and answers how the
 * attempt ended. `abortSignal` is the attempt's own, or `null` for an
 * attempt nothing can stop. An attempt that ends on its signal ends at
 * once, with the job's code still running, so this waits for that code
 * too: a case then counts every statement the job sent, including any it
 * sent after its attempt had ended.
 */
async function runPruneJobOver(wiring: MailTestWiring, abortSignal: AbortSignal | null): Promise<string>
{
    const frameworkJobs = new FrameworkJobRegistry();

    // The container only uses the class as a lookup token and never calls
    // `new` on it; the cast bridges the strict variance on the constructor
    // signature.
    wiring.container.registerFrameworkTransientFactory(
        PruneMailHistoryJob as unknown as ServiceConstructor<PruneMailHistoryJob>,
        () => new PruneMailHistoryJob(wiring.manager),
        "PruneMailHistoryJob"
    );

    const jobKey = frameworkJobs.register(wiring.container, PruneMailHistoryJob, "PruneMailHistoryJob");
    const kernel = JobKernelHarness.kernelOver(wiring.container, { frameworkJobs: frameworkJobs });
    const result = await kernel.runAttempt(JobKernelHarness.attemptAt(jobKey, {
        kind: "framework",
        maxAttempts: 1,
        abortSignal: abortSignal,
    }));

    if (result.outcome !== "finished" && result.unsettledWork !== null)
    {
        await result.unsettledWork;
    }

    return result.outcome;
}

beforeAll(async () =>
{
    mailClassesTree = await ScannedFixtureTree.scan(MAIL_CLASSES_APP_PATH);
});

beforeEach(() =>
{
    const capture = installCapturingLogger();

    logTransport = capture.transport;
    restoreLogger = capture.restore;
    Clock.bind(new FrozenClock(NOW));
});

afterEach(async () =>
{
    for (const fakeDatabase of fakeDatabases.splice(0))
    {
        await fakeDatabase.release();
    }

    resetBoundClock();
    restoreLogger();
});

describe("the mail history — the row each outcome writes", () =>
{
    test("a sent inline mail writes one row: its id, mailer and subject, the sender as an inbox shows it, every recipient list as it was given, one attempt, no error, at the framework clock's now", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();

        const sent = await wiring.manager
            .to([{ address: "ada@example.test", name: "Ada Lovelace" }, "grace@example.test"])
            .cc("copied@example.test")
            .bcc({ address: "hidden@example.test", name: "Hidden" })
            .send({ subject: "Your invoice", text: "Attached." });

        const row = onlyHistoryRowOn(fakeDatabase);

        expect(row).toEqual({
            id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
            messageId: sent.messageId,
            mailer: "primary",
            status: "sent",
            mailClass: null,
            subject: "Your invoice",
            sender: "Example <hello@example.test>",
            recipients: {
                to: [{ address: "ada@example.test", name: "Ada Lovelace" }, { address: "grace@example.test", name: null }],
                cc: [{ address: "copied@example.test", name: null }],
                bcc: [{ address: "hidden@example.test", name: "Hidden" }],
            },
            attempts: 1,
            error: null,
            recordedAt: expect.anything(),
        });
        expect(row.recordedAt.toEpochMilliseconds()).toBe(NOW.toEpochMilliseconds());
    });

    test("a sent mail class is recorded under its class's name, and each row has an id of its own", async () =>
    {
        const fakeDatabase = newFakeDatabase();
        const wiring = await MailTestWiring.create({
            container: mailClassesTree.createContainer(),
            database: fakeDatabase,
            mail: { history: { enabled: true } },
        });

        await wiring.manager.to("ada@example.test").send(QueueingReceiptMail, { orderId: "A-1" });
        await wiring.manager.mailer("secondary").to("ada@example.test").send(QueueingReceiptMail, { orderId: "A-2" });

        const rows = historyRowsOn(fakeDatabase);

        expect(rows.map((row) => [row.mailClass, row.mailer, row.subject])).toEqual([
            ["QueueingReceiptMail", "primary", "Receipt for order A-1"],
            ["QueueingReceiptMail", "secondary", "Receipt for order A-2"],
        ]);
        expect(new Set(rows.map((row) => row.id)).size).toBe(2);
    });

    test("a mail the mailer failed to send is recorded as failed, with its subject, its sender and the failure's message", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();
        const transportFailure = new MailTransportError("primary", "ECONNECTION", "the mail server could not be reached");

        wiring.driver().failNextSendWith(transportFailure);

        await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send({ subject: "Lost on the way", text: "body" }),
            MailTransportError
        );

        expect(onlyHistoryRowOn(fakeDatabase)).toMatchObject({
            status: "failed",
            subject: "Lost on the way",
            sender: "Example <hello@example.test>",
            attempts: 1,
            error: transportFailure.message,
        });
    });

    test("a mail that could not be built is recorded as failed with no subject, and with a sender only when the call named one", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();

        await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send({ subject: "   ", text: "body" }),
            MailContentError
        );
        await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").from({ address: "billing@example.test", name: "Billing" }).send({ subject: "   ", text: "body" }),
            MailContentError
        );

        expect(historyRowsOn(fakeDatabase).map((row) => [row.status, row.subject, row.sender])).toEqual([
            ["failed", null, null],
            ["failed", null, "Billing <billing@example.test>"],
        ]);
        expect(historyRowsOn(fakeDatabase).every((row) => typeof row.error === "string" && row.error.length > 0)).toBe(true);
    });

    test("a queued mail a delivery sent is recorded with the attempt that sent it, under the message id it was queued with", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();
        const storedMail = TestQueuedMails.inline();

        await MailManager.dispatcherOf(wiring.manager).deliverQueuedMail(storedMail, { number: 2, signal: new AbortController().signal });

        expect(onlyHistoryRowOn(fakeDatabase)).toMatchObject({
            messageId: storedMail.messageId,
            status: "sent",
            subject: "Stored subject",
            attempts: 2,
            error: null,
        });
    });

    test("a queued mail that will not be tried again is recorded as failed with its last attempt's number, its class's name, no subject, and a sender only when the call that queued it named one", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();
        const dispatcher = MailManager.dispatcherOf(wiring.manager);
        const failure = new MailTransportError("primary", "ETIMEDOUT", "the mail server stopped answering");

        await dispatcher.reportQueuedMailFailure(
            TestQueuedMails.inline({ mail: { kind: "class", classKey: "modules/Orders/ReceiptMail.ts#ReceiptMail", className: "ReceiptMail", props: {} } }),
            failure,
            3,
            QUEUED_JOB_ID
        );
        await dispatcher.reportQueuedMailFailure(TestQueuedMails.inline({ from: { address: "billing@example.test", name: null } }), failure, 1, QUEUED_JOB_ID);

        expect(historyRowsOn(fakeDatabase).map((row) => [row.status, row.mailClass, row.subject, row.sender, row.attempts, row.error])).toEqual([
            ["failed", "ReceiptMail", null, null, 3, failure.message],
            ["failed", null, null, "billing@example.test", 1, failure.message],
        ]);
    });

    test.each([
        ["its attempts were used by lost workers", "attempts-used", "outcome-unknown"],
        ["its lease was lost", "lease-lost", "outcome-unknown"],
        ["it runs once and had started", "run-once-started", "outcome-unknown"],
        ["it runs once and never started", "run-once-reclaims-used", "failed"],
    ] as const)("a queued mail whose worker was lost when %s is recorded as %s (%s), since only a mail that had started may have been sent", async (_description, lossReason, expectedStatus) =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();

        await MailManager.dispatcherOf(wiring.manager).reportQueuedMailFailure(
            TestQueuedMails.inline(),
            new JobWorkerLostError("DeliverQueuedMailOnceJob", lossReason),
            1,
            QUEUED_JOB_ID
        );

        expect(onlyHistoryRowOn(fakeDatabase).status).toBe(expectedStatus);
    });

    test("a queued mail whose last attempt passed its timeout is recorded as outcome-unknown, and its row's error says why: whether the mail was sent is not known", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();

        await MailManager.dispatcherOf(wiring.manager).reportQueuedMailFailure(
            TestQueuedMails.inline(),
            new JobTimedOutError("DeliverQueuedMailJob", 30_000),
            3,
            QUEUED_JOB_ID
        );

        const row = onlyHistoryRowOn(fakeDatabase);
        const unknownOutcomeMessage = "Whether the mail was sent is not known: the attempt sending it passed its timeout " +
            "of 30000ms before it finished, and the mail server may already have taken the mail.";

        expect([row.status, row.attempts, row.error]).toEqual(["outcome-unknown", 3, unknownOutcomeMessage]);
        expect(wiring.events.failedEvents().map((event) => [event.reason, event.errorMessage])).toEqual([
            ["outcome-unknown", unknownOutcomeMessage],
        ]);
    });

    test("emoji and other characters outside ASCII in the subject, the sender's name, a recipient's name and the error are written as they are", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();
        const failure = new MailTransportError("primary", "ECONNECTION", "Verbindung abgelehnt \u{1F6AB}");

        wiring.driver().failNextSendWith(failure);

        await FailureCapture.rejection(
            async () => await wiring.manager
                .to({ address: "ada@example.test", name: "Åda \u{1F469}\u200D\u{1F4BB}" })
                .from({ address: "hello@example.test", name: "Grüße \u{1F642}" })
                .send({ subject: "\u{1F389} Willkommen, Åda", text: "body" }),
            MailTransportError
        );

        const row = onlyHistoryRowOn(fakeDatabase);

        expect(row.subject).toBe("\u{1F389} Willkommen, Åda");
        expect(row.sender).toContain("Grüße \u{1F642}");
        expect(row.recipients).toEqual({ to: [{ address: "ada@example.test", name: "Åda \u{1F469}\u200D\u{1F4BB}" }], cc: [], bcc: [] });
        expect(row.error).toContain("Verbindung abgelehnt \u{1F6AB}");
    });

    test("the row's error is the message the mail's failed event carries", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();

        wiring.driver().failNextSendWith(new Error("first line\nsecond line"));

        await FailureCapture.rejection(async () => await wiring.manager.to("ada@example.test").send({ subject: "Hello", text: "body" }), Error);

        const [failedEvent] = wiring.events.failedEvents();

        expect(failedEvent?.errorMessage).toBeString();
        expect(onlyHistoryRowOn(fakeDatabase).error).toBe(failedEvent?.errorMessage as string);
    });
});

describe("the mail history — when the row is written", () =>
{
    test("a sent mail's row is written before its MailSentEvent is dispatched, so a listener finds the row its event is about", async () =>
    {
        const holder: { fakeDatabase: FakeDatabase | null } = { fakeDatabase: null };
        const { wiring, fakeDatabase } = await historyOverFake({}, {
            recorderOptions: {
                observe: () => `rows written: ${holder.fakeDatabase === null ? "unknown" : historyRowsOn(holder.fakeDatabase).length}`,
            },
        });

        holder.fakeDatabase = fakeDatabase;
        await wiring.manager.to("ada@example.test").send({ subject: "Ordered", text: "body" });

        expect(wiring.events.recorder.deliveries().map((delivery) => [delivery.eventName, delivery.observation])).toEqual([
            ["MailSentEvent", "rows written: 1"],
        ]);
    });

    test("a failed mail's row is written before its MailFailedEvent is dispatched", async () =>
    {
        const holder: { fakeDatabase: FakeDatabase | null } = { fakeDatabase: null };
        const { wiring, fakeDatabase } = await historyOverFake({}, {
            recorderOptions: {
                observe: () => `rows written: ${holder.fakeDatabase === null ? "unknown" : historyRowsOn(holder.fakeDatabase).length}`,
            },
        });

        holder.fakeDatabase = fakeDatabase;
        wiring.driver().failNextSendWith(new MailTransportError("primary", "ECONNECTION", "refused"));

        await FailureCapture.rejection(async () => await wiring.manager.to("ada@example.test").send({ subject: "Ordered", text: "body" }), MailTransportError);

        expect(wiring.events.recorder.deliveries().map((delivery) => [delivery.eventName, delivery.observation])).toEqual([
            ["MailFailedEvent", "rows written: 1"],
        ]);
    });

    test("a call refused before the mail is built writes no row: an unknown mailer, and a send inside a transaction", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();
        let refusalInsideTransaction: unknown = null;

        FailureCapture.thrown(() => wiring.manager.mailer("nowhere"), UnknownMailerError);

        await fakeDatabase.manager.connection().transaction(async () =>
        {
            refusalInsideTransaction = await wiring.manager.to("ada@example.test").send({ subject: "Inside", text: "body" }).then(
                () => null,
                (sendError: unknown) => sendError
            );
        });

        expect(refusalInsideTransaction).toBeInstanceOf(MailInTransactionError);
        expect(historyRowsOn(fakeDatabase)).toEqual([]);
        expect(wiring.events.namesHeard()).toEqual([]);
    });
});

describe("the mail history — off", () =>
{
    test("with the history off, a sent mail, a failed one and a queued mail's failure send no statement at all", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake({ enabled: false });

        await wiring.manager.to("ada@example.test").send({ subject: "Sent", text: "body" });
        wiring.driver().failNextSendWith(new MailTransportError("primary", "ECONNECTION", "refused"));
        await FailureCapture.rejection(async () => await wiring.manager.to("ada@example.test").send({ subject: "Failed", text: "body" }), MailTransportError);
        await MailManager.dispatcherOf(wiring.manager).reportQueuedMailFailure(TestQueuedMails.inline(), new Error("failed in the worker"), 1, QUEUED_JOB_ID);

        expect(wiring.manager.keepsHistory).toBe(false);
        expect(fakeDatabase.statements()).toEqual([]);
        expect(fakeDatabase.connections).toEqual([]);
        expect(wiring.events.namesHeard()).toEqual(["MailSentEvent", "MailFailedEvent", "MailFailedEvent"]);
    });

    test("the history is off unless the config turns it on, and keepsHistory says which", async () =>
    {
        const fakeDatabase = newFakeDatabase();
        const unconfigured = await MailTestWiring.create({ database: fakeDatabase });
        const { wiring: turnedOn } = await historyOverFake();

        await unconfigured.manager.to("ada@example.test").send({ subject: "Sent", text: "body" });

        expect(unconfigured.manager.keepsHistory).toBe(false);
        expect(turnedOn.manager.keepsHistory).toBe(true);
        expect(fakeDatabase.statements()).toEqual([]);
    });
});

describe("the mail history — a row that cannot be written", () =>
{
    test("a history table that does not exist is logged as an error naming the mail, its status, the table and the command that creates it, and the mail is still sent and its event dispatched", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();
        const tableMissing = missingTableFailure();

        failStatementsHolding(fakeDatabase, "insert into \"mail_history\"", tableMissing);

        const sent = await wiring.manager.to("ada@example.test").send({ subject: "Still sent", text: "body" });

        expect(wiring.driver().sentMails.map((mail) => mail.subject)).toEqual(["Still sent"]);
        expect(wiring.events.namesHeard()).toEqual(["MailSentEvent"]);
        expect(await mailChannelErrors()).toEqual([{
            message: WRITE_FAILURE_MESSAGE,
            context: { messageId: sent.messageId, status: "sent", table: "mail_history", error: tableMissing.message },
        }]);
    });

    test("a write that fails for another reason, such as a connection the database refused, is logged the same way and never thrown", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake({ table: "sent_mail" });

        failStatementsHolding(fakeDatabase, "insert into \"sent_mail\"", new Error("connection refused by the database server"));

        await wiring.manager.to("ada@example.test").send({ subject: "Still sent", text: "body" });

        expect(wiring.driver().sentMails).toHaveLength(1);
        expect(await mailChannelErrors()).toEqual([{
            message: WRITE_FAILURE_MESSAGE,
            context: expect.objectContaining({ status: "sent", table: "sent_mail", error: "connection refused by the database server" }),
        }]);
    });

    test("a failed mail whose row cannot be written still throws the mail's own failure, and its failed event is still dispatched", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();
        const transportFailure = new MailTransportError("primary", "ECONNECTION", "the mail server could not be reached");

        failStatementsHolding(fakeDatabase, "insert into \"mail_history\"", missingTableFailure());
        wiring.driver().failNextSendWith(transportFailure);

        const thrown = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send({ subject: "Lost", text: "body" }),
            MailTransportError
        );

        expect(thrown).toBe(transportFailure);
        expect(wiring.events.failedEvents().map((event) => event.reason)).toEqual(["transport"]);
        expect((await mailChannelErrors()).map((entry) => entry.context["status"])).toEqual(["failed"]);
    });

    test("with the history on in an app with no Database module, the missing module is logged for each mail, and the mail is still sent", async () =>
    {
        const wiring = await MailTestWiring.create({ mail: { history: { enabled: true } } });

        await wiring.manager.to("ada@example.test").send({ subject: "Still sent", text: "body" });

        const errors = await mailChannelErrors();

        expect(wiring.driver().sentMails).toHaveLength(1);
        expect(errors).toHaveLength(1);
        expect(errors[0]?.message).toBe(WRITE_FAILURE_MESSAGE);
        expect(errors[0]?.context["error"]).toContain("this app has not registered the Database module");
    });

    test("the log line for a row that could not be written holds no body and no recipient", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();

        failStatementsHolding(fakeDatabase, "insert into \"mail_history\"", missingTableFailure());
        await wiring.manager.to("ada@example.test").send({ subject: "Private subject", text: "A body with a signed link" });

        const loggedText = JSON.stringify((await mailChannelErrors()).map((entry) => [entry.message, entry.context]));

        expect(loggedText).not.toContain("A body with a signed link");
        expect(loggedText).not.toContain("ada@example.test");
        expect(loggedText).not.toContain("Private subject");
    });
});

describe("the mail history — where it is kept", () =>
{
    test("rows go to the write side of the default connection, even where reads go to a replica", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake({}, {}, { withReadReplica: true });

        await wiring.manager.to("ada@example.test").send({ subject: "Sent", text: "body" });

        expect(fakeDatabase.statements({ side: ConnectionSide.Write }).map((statement) => statement.connectionName)).toEqual(["primary"]);
        expect(fakeDatabase.statements({ side: ConnectionSide.Read })).toEqual([]);
    });

    test("mail.history.connection names another connection, and mail.history.table another table, for the rows and for the prune", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake(
            { connection: "archive", table: "sent_mail" },
            {},
            { extraConnections: { archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "app_user" } } }
        );

        reportDeletedCounts(fakeDatabase, [4]);
        await wiring.manager.to("ada@example.test").send({ subject: "Archived", text: "body" });

        expect(await wiring.manager.pruneHistory()).toBe(4);
        expect(onlyHistoryRowOn(fakeDatabase, "sent_mail").subject).toBe("Archived");
        expect(fakeDatabase.statements({ connectionName: "archive" })).toHaveLength(2);
        expect(fakeDatabase.statements({ connectionName: "primary" })).toEqual([]);
        expect(pruneDeletesOn(fakeDatabase)[0]?.text).toStartWith("delete from \"sent_mail\"");
    });
});

describe("the mail history — pruning old rows", () =>
{
    test("a prune deletes, in one statement, the rows recorded up to the default thirty days ago, at most a chunk of them", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();

        reportDeletedCounts(fakeDatabase, [3]);

        expect(await wiring.manager.pruneHistory()).toBe(3);

        const deletes = pruneDeletesOn(fakeDatabase);

        expect(deletes).toHaveLength(1);
        expect(deletes[0]?.text).toBe(
            "delete from \"mail_history\" where \"mail_history\".\"id\" in (select \"mail_history\".\"id\" as \"id\" from " +
            "\"mail_history\" where \"mail_history\".\"recorded_at\" <= $1 limit $2)"
        );
        expect((deletes[0]?.parameters[0] as Instant).toEpochMilliseconds()).toBe(NOW.toEpochMilliseconds() - THIRTY_DAYS_MS);
        expect(deletes[0]?.parameters[1]).toBe(PRUNE_CHUNK_SIZE);
    });

    test("mail.history.retention sets how old a row is before it is deleted", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake({ retention: Duration.ofHours(36) });

        await wiring.manager.pruneHistory();

        expect((pruneDeletesOn(fakeDatabase)[0]?.parameters[0] as Instant).toEpochMilliseconds())
            .toBe(NOW.toEpochMilliseconds() - 36 * 60 * 60 * 1000);
    });

    test("a full chunk is followed by another statement, until a chunk comes back short, and the prune answers their total", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();

        reportDeletedCounts(fakeDatabase, [PRUNE_CHUNK_SIZE, PRUNE_CHUNK_SIZE, 7]);

        expect(await wiring.manager.pruneHistory()).toBe(2 * PRUNE_CHUNK_SIZE + 7);
        expect(pruneDeletesOn(fakeDatabase)).toHaveLength(3);
    });

    test("a last chunk that is exactly full is followed by one more statement, which finds nothing", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();

        reportDeletedCounts(fakeDatabase, [PRUNE_CHUNK_SIZE]);

        expect(await wiring.manager.pruneHistory()).toBe(PRUNE_CHUNK_SIZE);
        expect(pruneDeletesOn(fakeDatabase)).toHaveLength(2);
    });

    test("a prune told to stop does so after the chunk it is on, answering what it deleted, and is asked only between full chunks", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();
        let timesAsked = 0;

        reportDeletedCounts(fakeDatabase, [PRUNE_CHUNK_SIZE, PRUNE_CHUNK_SIZE, PRUNE_CHUNK_SIZE]);

        const deletedCount = await wiring.manager.pruneHistory(() =>
        {
            timesAsked += 1;

            return timesAsked === 2;
        });

        expect(deletedCount).toBe(2 * PRUNE_CHUNK_SIZE);
        expect(pruneDeletesOn(fakeDatabase)).toHaveLength(2);
        expect(timesAsked).toBe(2);
    });

    test("a prune that deletes less than a chunk never asks whether to stop, since it has finished", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();
        let timesAsked = 0;

        reportDeletedCounts(fakeDatabase, [12]);

        await wiring.manager.pruneHistory(() =>
        {
            timesAsked += 1;

            return true;
        });

        expect(timesAsked).toBe(0);
    });

    test("a prune of a table that does not exist throws MailHistoryTableMissingError, naming the table, with the database's error as its cause", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake({ table: "sent_mail" });
        const tableMissing = missingTableFailure("sent_mail");

        failStatementsHolding(fakeDatabase, "delete from", tableMissing);

        const refusal = await FailureCapture.rejection(async () => await wiring.manager.pruneHistory(), MailHistoryTableMissingError);

        expect(refusal.tableName).toBe("sent_mail");
        expect(refusal.cause).toBe(tableMissing);
    });

    test("a prune that fails with any other SQL state, or with an error that has none, throws that error itself", async () =>
    {
        const failures: readonly Error[] = [
            new QueryExecutionError("permission denied for table mail_history", { sqlState: "42501", sql: "delete", parameterCount: 2 }),
            new QueryExecutionError("the server gave no state", { sqlState: null, sql: "delete", parameterCount: 2 }),
            new Error("the connection was lost"),
        ];

        for (const failure of failures)
        {
            const { wiring, fakeDatabase } = await historyOverFake();

            failStatementsHolding(fakeDatabase, "delete from", failure);

            const thrown = await wiring.manager.pruneHistory().then(() => null, (pruneError: unknown) => pruneError);

            expect(thrown).toBe(failure);
        }
    });

    test("a prune runs with the history off, since rows written before it was turned off still age", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake({ enabled: false });

        reportDeletedCounts(fakeDatabase, [2]);

        expect(await wiring.manager.pruneHistory()).toBe(2);
    });
});

describe("PruneMailHistoryJob — the framework's hourly prune", () =>
{
    test("it gets one attempt and ten minutes, since the next run deletes what a failed or interrupted one left", () =>
    {
        expect(PruneMailHistoryJob.maxAttempts).toBe(1);
        expect(PruneMailHistoryJob.timeout.toMilliseconds()).toBe(10 * 60 * 1000);
        expect(PruneMailHistoryJob.displayName).toBe("PruneMailHistoryJob");
    });

    test("run by the job runtime, it prunes every chunk and finishes", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();

        reportDeletedCounts(fakeDatabase, [PRUNE_CHUNK_SIZE, 5]);

        expect(await runPruneJobOver(wiring, null)).toBe("finished");
        expect(pruneDeletesOn(fakeDatabase)).toHaveLength(2);
    });

    test("with the history turned off since it was queued, it sends no statement and finishes", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake({ enabled: false });

        reportDeletedCounts(fakeDatabase, [PRUNE_CHUNK_SIZE]);

        expect(await runPruneJobOver(wiring, null)).toBe("finished");
        expect(fakeDatabase.statements()).toEqual([]);
    });

    test("once its attempt is told to stop, it stops between chunks, leaving the rest for the next run", async () =>
    {
        const { wiring, fakeDatabase } = await historyOverFake();
        const stopRequest = new AbortController();
        const remainingDeletedCounts = [PRUNE_CHUNK_SIZE, PRUNE_CHUNK_SIZE, PRUNE_CHUNK_SIZE];

        // The attempt is told to stop while its first chunk is being deleted.
        fakeDatabase.answerUnmatchedStatementsWith((statement) =>
        {
            if (statement.text.startsWith("delete from") === false)
            {
                return null;
            }

            stopRequest.abort(new Error("the worker is stopping"));

            return { rows: [], affectedCount: remainingDeletedCounts.shift() ?? 0 };
        });

        expect(await runPruneJobOver(wiring, stopRequest.signal)).toBe("interrupted");
        expect(pruneDeletesOn(fakeDatabase)).toHaveLength(1);
    });
});
