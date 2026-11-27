import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import type { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { TransactionSettledError } from "@voltis/modules/Database/Errors/TransactionSettledError";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import { MailInTransactionError } from "@voltis/modules/Mail/Errors/MailInTransactionError";
import { MailQueueUnavailableError } from "@voltis/modules/Mail/Errors/MailQueueUnavailableError";
import type { MailManager } from "@voltis/modules/Mail/MailManager";
import type { PendingMail } from "@voltis/modules/Mail/PendingMail";
import { QueuePushInManualTransactionError } from "@voltis/modules/Queue/Errors/QueuePushInManualTransactionError";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LeftRunningWork } from "@voltis/modules/Testing/Internal/Async/LeftRunningWork";
import { installTestConfigRepository } from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { TestEventDispatcher } from "@voltis/modules/Testing/Internal/Events/TestEventDispatcher";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { InMemoryMailDriver } from "@voltis/modules/Testing/Internal/Mail/InMemoryMailDriver";
import { MailModuleBoot } from "@voltis/modules/Testing/Internal/Mail/MailModuleBoot";
import { MailTestWiring } from "@voltis/modules/Testing/Internal/Mail/MailTestWiring";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";
import { GreetingWording } from "../fixtures/mail-classes-app/modules/Greetings/Application/Services/GreetingWording";
import { WelcomeMail } from "../fixtures/mail-classes-app/modules/Greetings/Application/Mail/WelcomeMail";

/**
 * Mail and the database transactions around the call that sends it.
 *
 * A mail that has been sent cannot be taken back, so `send()` is refused
 * wherever a transaction that may yet roll back is open around it, and
 * goes out wherever none is: before one, after one, and in each callback
 * that runs once a commit stands. A refusal is made before anything of
 * the mail runs, so it builds no mail, hands the driver nothing and
 * dispatches no event.
 *
 * `queue()` is the call for inside a transaction, and the queue decides
 * where the mail goes. Its refusals are here: the two places the queue
 * itself refuses a push, and an application with no queue at all.
 */

const MAIL_CLASSES_APP_PATH: string = fileURLToPath(new URL("../fixtures/mail-classes-app", import.meta.url));

/** What the error says for a transaction open around the call, after the mail's own label. */
const OPEN_TRANSACTION_WORDING: string =
    " cannot be sent with send() here: a database transaction is open around the call (the database reports " +
    "'after-commit'), and a mail that has been sent cannot be taken back if the transaction rolls back. Use queue(), " +
    "which sends the mail only if the transaction commits, or send it from transactional()'s afterCommit option.";

/** What the error says beside an open `beginTransaction()` handle, after the mail's own label. */
const OPEN_HANDLE_WORDING: string =
    " cannot be sent with send() here: a beginTransaction() handle is open in this request, and a mail that has been " +
    "sent cannot be taken back if that transaction rolls back. Send it after the handle's commit, or from the handle's " +
    "afterCommit().";

/** What the error says to work a settled transaction left running, after the mail's own label. */
const SETTLED_TRANSACTION_WORDING: string =
    " cannot be sent with send() here: this code was started inside a transaction that has since ended, and was left " +
    "running. Await the work inside its transaction, and send the mail once that transaction has committed.";

/** An event a case dispatches or declares, to send from the listener that hears it. */
class OrderNotedEvent extends ApplicationEvent {}

/** How one `send()` ended, kept so a case can read it after the transaction or callback it ran in. */
type SendAttempt =
    | { readonly outcome: "sent"; readonly subject: string }
    | { readonly outcome: "refused"; readonly subject: string; readonly refusal: unknown };

/** A fake database with the mail module wired over it, and a way to send a mail and keep how it ended. */
type MailOverDatabase = {
    readonly database: FakeDatabase;
    readonly wiring: MailTestWiring;

    /** Sends an inline mail with `subject` to one recipient, and resolves with how the send ended, never throwing. */
    readonly attemptSend: (subject: string) => Promise<SendAttempt>;
};

let mailClassesTree: ScannedFixtureTree;

let configRepository: ConfigRepository;

let restoreLogger: () => void = () => undefined;

const boundDatabases: FakeDatabase[] = [];

/**
 * A fake database bound as a booted app has it, with a second connection,
 * `archive`, for the cases about two connections. The unit of work's
 * commits deliver to the listeners `registerListeners` registers.
 */
function boundDatabase(registerListeners?: (events: EventRegistrar) => void): FakeDatabase
{
    const database = FakeDatabase.bind({
        withUnitOfWork: true,
        extraConnections: { archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "app_user" } },
        ...(registerListeners === undefined ? {} : { registerListeners: registerListeners }),
    });

    boundDatabases.push(database);

    return database;
}

async function attemptSendThrough(pendingMail: PendingMail, subject: string): Promise<SendAttempt>
{
    try
    {
        await pendingMail.send({ subject: subject, text: "body" });

        return { outcome: "sent", subject: subject };
    }
    catch (refusal)
    {
        return { outcome: "refused", subject: subject, refusal: refusal };
    }
}

/**
 * The mail module over a bound fake database. A listener the unit of
 * work delivers to is registered before the wiring exists, so it sends
 * through `attemptSend`, which reads the wiring when it is called.
 */
async function mailOverDatabase(registerListeners?: (events: EventRegistrar) => void): Promise<MailOverDatabase>
{
    const database = boundDatabase(registerListeners);
    const wiring = await MailTestWiring.create({ database: database });

    return {
        database: database,
        wiring: wiring,
        attemptSend: async (subject) => await attemptSendThrough(wiring.manager.to("ada@example.test"), subject),
    };
}

/** The `MailInTransactionError` an attempt was refused with; fails naming how the attempt ended otherwise. */
function transactionRefusalOf(attempt: SendAttempt | undefined): MailInTransactionError
{
    if (attempt === undefined || attempt.outcome !== "refused")
    {
        throw new Error(`expected the send to be refused, but ${attempt === undefined ? "it never ran" : `'${attempt.subject}' was sent`}`);
    }

    if ((attempt.refusal instanceof MailInTransactionError) === false)
    {
        throw new Error(`expected a MailInTransactionError, but the send was refused with ${String(attempt.refusal)}`, { cause: attempt.refusal });
    }

    return attempt.refusal;
}

/** That a refused send left nothing behind it: the driver was handed nothing, and no mail event was dispatched. */
function expectNothingSentOrDispatched(wiring: MailTestWiring): void
{
    expect(wiring.driver().sentMails).toEqual([]);
    expect(wiring.events.namesHeard()).toEqual([]);
}

/**
 * The Mail module booted beside the Events and Queue modules over
 * `database`, as an app with a database queue connection boots them, its
 * one mailer sending through an in-memory driver.
 */
async function bootMailWithDatabaseQueueOver(database: FakeDatabase): Promise<{ readonly mail: MailManager; readonly driver: InMemoryMailDriver }>
{
    const { mail } = await MailModuleBoot.boot(configRepository, { container: database.container });

    return { mail: mail, driver: await MailModuleBoot.giveInMemoryDriver(mail, "log") };
}

/** Every statement the fake ran that writes a job, on any connection. */
function jobInsertsOn(database: FakeDatabase): readonly string[]
{
    return database.statements().map((statement) => statement.text).filter((text) => text.startsWith("insert into \"jobs\""));
}

beforeAll(async () =>
{
    mailClassesTree = await ScannedFixtureTree.scan(MAIL_CLASSES_APP_PATH);
});

beforeEach(() =>
{
    restoreLogger = installCapturingLogger().restore;
    configRepository = installTestConfigRepository();
});

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }

    resetFrameworkGlobals();
    GreetingWording.resetBuiltCount();
    restoreLogger();
});

describe("send() with no transaction open around the call", () =>
{
    test("the mail is sent now, before send() resolves", async () =>
    {
        const { wiring, attemptSend } = await mailOverDatabase();

        expect(await attemptSend("No transaction")).toEqual({ outcome: "sent", subject: "No transaction" });
        expect(wiring.driver().sentMails.map((mail) => mail.subject)).toEqual(["No transaction"]);
    });

    test("once a transaction has committed or rolled back, a send after it is no longer refused", async () =>
    {
        const { database, wiring, attemptSend } = await mailOverDatabase();

        await database.manager.connection().transaction(async () => undefined);

        const afterCommit = await attemptSend("After a commit");

        await FailureCapture.rejection(async () => await database.manager.connection().transaction(async () =>
        {
            throw new Error("the transaction's own work failed");
        }));

        const afterRollback = await attemptSend("After a rollback");

        expect([afterCommit.outcome, afterRollback.outcome]).toEqual(["sent", "sent"]);
        expect(wiring.driver().sentMails.map((mail) => mail.subject)).toEqual(["After a commit", "After a rollback"]);
    });
});

describe("send() inside a transaction — refused before anything of the mail runs", () =>
{
    test("inside db().transaction(), the send is refused, telling the caller to use queue() or transactional()'s afterCommit option", async () =>
    {
        const { database, wiring, attemptSend } = await mailOverDatabase();
        const attempt = await database.manager.connection().transaction(async () => await attemptSend("Inside a transaction"));
        const refusal = transactionRefusalOf(attempt);

        expect(refusal.placement).toBe("after-commit");
        expect(refusal.mailName).toBe("An inline mail");
        expect(refusal.message).toBe(`An inline mail${OPEN_TRANSACTION_WORDING}`);
        expectNothingSentOrDispatched(wiring);
    });

    test("inside transactional(), the send is refused the same way", async () =>
    {
        const { database, wiring, attemptSend } = await mailOverDatabase();
        const attempt = await runInTestRequestScope(
            async () => await database.engine.transactional(async () => await attemptSend("Inside transactional()"))
        );

        expect(transactionRefusalOf(attempt).placement).toBe("after-commit");
        expectNothingSentOrDispatched(wiring);
    });

    test("inside a nested transaction, which is a savepoint of the outer one, the send is refused", async () =>
    {
        const { database, wiring, attemptSend } = await mailOverDatabase();
        const attempt = await database.manager.connection().transaction(
            async () => await database.manager.connection().transaction(async () => await attemptSend("Inside a savepoint"))
        );

        expect(transactionRefusalOf(attempt).placement).toBe("after-commit");
        expectNothingSentOrDispatched(wiring);
    });

    test("in a listener reached by a dispatch() made inside a transaction, the send is refused, and the same listener sends when the dispatch is made outside one", async () =>
    {
        const { database, wiring, attemptSend } = await mailOverDatabase();
        const attempts: SendAttempt[] = [];
        const dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) => events.listen(OrderNotedEvent, async () =>
        {
            attempts.push(await attemptSend(`From the listener, delivery ${attempts.length + 1}`));
        }));

        await database.manager.connection().transaction(async () =>
        {
            await dispatcher.dispatch(new OrderNotedEvent());
        });
        await dispatcher.dispatch(new OrderNotedEvent());

        expect(transactionRefusalOf(attempts[0]).placement).toBe("after-commit");
        expect(attempts[1]).toEqual({ outcome: "sent", subject: "From the listener, delivery 2" });
        expect(wiring.driver().sentMails.map((mail) => mail.subject)).toEqual(["From the listener, delivery 2"]);
    });

    test("the refusal names the mail class, which is never built: neither its constructor nor its subject runs", async () =>
    {
        const database = boundDatabase();
        const wiring = await MailTestWiring.create({ container: mailClassesTree.createContainer(), database: database });
        const refusal = await database.manager.connection().transaction(async () => await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send(WelcomeMail, { name: "Ada" }),
            MailInTransactionError
        ));

        expect(refusal.mailName).toBe("The mail 'WelcomeMail'");
        expect(refusal.message).toBe(`The mail 'WelcomeMail'${OPEN_TRANSACTION_WORDING}`);
        expect(GreetingWording.builtCount).toBe(0);
        expectNothingSentOrDispatched(wiring);
    });

    test("an inline mail's own fields are not read before the refusal", async () =>
    {
        const { database, wiring } = await mailOverDatabase();
        const fieldsRead: string[] = [];
        const watchedMail = {
            get subject(): string
            {
                fieldsRead.push("subject");

                return "Never read";
            },
            get text(): string
            {
                fieldsRead.push("text");

                return "body";
            },
        };

        await database.manager.connection().transaction(async () =>
        {
            await FailureCapture.rejection(async () => await wiring.manager.to("ada@example.test").send(watchedMail), MailInTransactionError);
        });

        expect(fieldsRead).toEqual([]);
    });

    test("a refused send leaves the transaction usable: it commits, and a send after it goes out", async () =>
    {
        const { database, wiring, attemptSend } = await mailOverDatabase();
        const committed = await database.manager.connection().transaction(async () =>
        {
            const insideAttempt = await attemptSend("Refused inside");

            return { insideAttempt: insideAttempt, ownResult: "the transaction's own result" };
        });

        expect(transactionRefusalOf(committed.insideAttempt).placement).toBe("after-commit");
        expect(committed.ownResult).toBe("the transaction's own result");
        expect((await attemptSend("Sent after")).outcome).toBe("sent");
        expect(wiring.driver().sentMails.map((mail) => mail.subject)).toEqual(["Sent after"]);
    });
});

describe("send() beside a beginTransaction() handle", () =>
{
    test("with a handle open in the request, the send is refused, telling the caller to send after the handle's commit; after the commit it goes out", async () =>
    {
        const { database, wiring, attemptSend } = await mailOverDatabase();
        const { whileOpen, afterCommit } = await runInTestRequestScope(async () =>
        {
            const handle = await database.manager.connection().beginTransaction();
            const attemptWhileOpen = await attemptSend("While the handle is open");

            await handle.commit();

            return { whileOpen: attemptWhileOpen, afterCommit: await attemptSend("After the handle's commit") };
        });
        const refusal = transactionRefusalOf(whileOpen);

        expect(refusal.placement).toBe("manual-handle-open");
        expect(refusal.message).toBe(`An inline mail${OPEN_HANDLE_WORDING}`);
        expect(afterCommit).toEqual({ outcome: "sent", subject: "After the handle's commit" });
        expect(wiring.driver().sentMails.map((mail) => mail.subject)).toEqual(["After the handle's commit"]);
        expect(wiring.events.namesHeard()).toEqual(["MailSentEvent"]);
    });

    test("after the handle's rollback, a send in the same request goes out", async () =>
    {
        const { database, attemptSend } = await mailOverDatabase();
        const afterRollback = await runInTestRequestScope(async () =>
        {
            const handle = await database.manager.connection().beginTransaction();

            await handle.rollback();

            return await attemptSend("After the handle's rollback");
        });

        expect(afterRollback).toEqual({ outcome: "sent", subject: "After the handle's rollback" });
    });

    test("a send from the handle's own afterCommit() goes out", async () =>
    {
        const { database, attemptSend } = await mailOverDatabase();
        const attemptsFromHook: SendAttempt[] = [];

        await runInTestRequestScope(async () =>
        {
            const handle = await database.manager.connection().beginTransaction();

            handle.afterCommit(async () =>
            {
                attemptsFromHook.push(await attemptSend("From the handle's afterCommit()"));
            });
            await handle.commit();
        });

        expect(attemptsFromHook).toEqual([{ outcome: "sent", subject: "From the handle's afterCommit()" }]);
    });

    test("a handle opened outside any request scope cannot be seen, so a send beside it is not refused", async () =>
    {
        const { database, attemptSend } = await mailOverDatabase();
        const handle = await database.manager.connection().beginTransaction();

        try
        {
            expect(await attemptSend("Beside an unseen handle")).toEqual({ outcome: "sent", subject: "Beside an unseen handle" });
        }
        finally
        {
            await handle.rollback();
        }
    });
});

describe("send() from work a settled transaction left running", () =>
{
    test("work started inside a transaction and not awaited is refused once the transaction has committed, telling the caller to await it inside", async () =>
    {
        const { database, wiring, attemptSend } = await mailOverDatabase();
        const transactionSettled = Promise.withResolvers<void>();
        const leftRunning = await database.manager.connection().transaction(
            async () => LeftRunningWork.startAfter(transactionSettled.promise, async () => await attemptSend("Left running past the commit"))
        );

        transactionSettled.resolve();

        const refusal = transactionRefusalOf(await leftRunning.settled);

        expect(refusal.placement).toBe("settled");
        expect(refusal.message).toBe(`An inline mail${SETTLED_TRANSACTION_WORDING}`);
        expectNothingSentOrDispatched(wiring);
    });

    test("the same work is refused after a rollback too", async () =>
    {
        const { database, wiring, attemptSend } = await mailOverDatabase();
        const transactionSettled = Promise.withResolvers<void>();
        const startedInside: LeftRunningWork<SendAttempt>[] = [];

        await FailureCapture.rejection(async () => await database.manager.connection().transaction(async () =>
        {
            startedInside.push(LeftRunningWork.startAfter(transactionSettled.promise, async () => await attemptSend("Left running past the rollback")));

            throw new Error("the transaction's own work failed");
        }));
        transactionSettled.resolve();

        expect(startedInside).toHaveLength(1);
        expect(transactionRefusalOf(await startedInside[0]?.settled).placement).toBe("settled");
        expectNothingSentOrDispatched(wiring);
    });
});

describe("send() in a callback that runs after the commit", () =>
{
    test("in a transaction's afterCommit() hook, the mail goes out, and not before the commit", async () =>
    {
        const { database, wiring, attemptSend } = await mailOverDatabase();
        const attemptsFromHook: SendAttempt[] = [];

        const sentBeforeTheCommit = await database.manager.connection().transaction(async (transaction) =>
        {
            transaction.afterCommit(async () =>
            {
                attemptsFromHook.push(await attemptSend("From the transaction's afterCommit()"));
            });

            return wiring.driver().sentMails.length;
        });

        expect(sentBeforeTheCommit).toBe(0);
        expect(attemptsFromHook).toEqual([{ outcome: "sent", subject: "From the transaction's afterCommit()" }]);
    });

    test("in transactional()'s afterCommit option, which the refusal names, the mail goes out", async () =>
    {
        const { database, attemptSend } = await mailOverDatabase();
        const attemptsFromOption: SendAttempt[] = [];

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () => undefined, {
                afterCommit: async () =>
                {
                    attemptsFromOption.push(await attemptSend("From transactional()'s afterCommit"));
                },
            });
        });

        expect(attemptsFromOption).toEqual([{ outcome: "sent", subject: "From transactional()'s afterCommit" }]);
    });

    test("in a callback queued with afterCommit() and run by a plain commit(), the mail goes out", async () =>
    {
        const { database, attemptSend } = await mailOverDatabase();
        const attemptsFromCallback: SendAttempt[] = [];

        await runInTestRequestScope(async () =>
        {
            database.engine.afterCommit(async () =>
            {
                attemptsFromCallback.push(await attemptSend("From afterCommit(), after commit()"));
            });
            await database.engine.commit();
        });

        expect(attemptsFromCallback).toEqual([{ outcome: "sent", subject: "From afterCommit(), after commit()" }]);
    });

    test("in a listener a commit delivers a declared event to, the mail goes out, from a plain commit() and from one inside transactional()", async () =>
    {
        const attempts: SendAttempt[] = [];
        const mailOver: { current: MailOverDatabase | null } = { current: null };

        mailOver.current = await mailOverDatabase((events) => events.listen(OrderNotedEvent, async () =>
        {
            if (mailOver.current !== null)
            {
                attempts.push(await mailOver.current.attemptSend(`From the commit's listener, delivery ${attempts.length + 1}`));
            }
        }));

        const { database } = mailOver.current;

        await runInTestRequestScope(async () =>
        {
            await database.engine.commit({ events: [new OrderNotedEvent()] });
        });
        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                await database.engine.commit({ events: [new OrderNotedEvent()] });
            });
        });

        expect(attempts).toEqual([
            { outcome: "sent", subject: "From the commit's listener, delivery 1" },
            { outcome: "sent", subject: "From the commit's listener, delivery 2" },
        ]);
    });

    test("an after-commit hook that runs while another connection's transaction is still open around it is refused, since that one may yet roll back", async () =>
    {
        const { database, wiring, attemptSend } = await mailOverDatabase();
        const attemptsFromHook: SendAttempt[] = [];

        await database.manager.connection("archive").transaction(async () =>
        {
            await database.manager.connection().transaction(async (transaction) =>
            {
                transaction.afterCommit(async () =>
                {
                    attemptsFromHook.push(await attemptSend("From a hook inside another transaction"));
                });
            });
        });

        expect(attemptsFromHook).toHaveLength(1);
        expect(transactionRefusalOf(attemptsFromHook[0]).placement).toBe("after-commit");
        expectNothingSentOrDispatched(wiring);
    });
});

describe("queue() — the calls that are refused", () =>
{
    test("in an application with no Queue module, queue() is refused, telling the caller to send with send(), inside a transaction or outside one", async () =>
    {
        const { database, wiring } = await mailOverDatabase();
        const outsideRefusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").queue({ subject: "Later", text: "body" }),
            MailQueueUnavailableError
        );
        const insideRefusal = await database.manager.connection().transaction(async () => await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").queue({ subject: "Later", text: "body" }),
            MailQueueUnavailableError
        ));

        expect(outsideRefusal.mailName).toBe("An inline mail");
        expect(outsideRefusal.message).toBe(
            "An inline mail cannot be queued: this application has no Queue module, which is what stores a queued " +
            "mail and sends it later. Send it now with send()."
        );
        expect(insideRefusal.message).toBe(outsideRefusal.message);
        expect(wiring.pushes).toEqual([]);
        expectNothingSentOrDispatched(wiring);
    });

    // Handles are tracked per request, so a handle on a connection the
    // queue never writes through is refused as well.
    test.each([
        ["the connection the queue writes through", "primary"],
        ["another connection", "archive"],
    ] as const)("with a beginTransaction() handle open in the request on %s, the queue refuses the mail, naming the framework job that carries it, and stores nothing", async (_label, handleConnectionName) =>
    {
        const database = boundDatabase();
        const { mail, driver } = await bootMailWithDatabaseQueueOver(database);
        const refusal = await runInTestRequestScope(async () =>
        {
            const handle = await database.manager.connection(handleConnectionName).beginTransaction();

            try
            {
                return await FailureCapture.rejection(
                    async () => await mail.to("ada@example.test").queue({ subject: "Beside a handle", text: "body" }),
                    QueuePushInManualTransactionError
                );
            }
            finally
            {
                await handle.rollback();
            }
        });

        expect(refusal).toMatchObject({ className: "DeliverQueuedMailOnceJob", kind: "framework" });
        expect(refusal.message).toContain("Job 'DeliverQueuedMailOnceJob' cannot be queued while a beginTransaction() handle is open in the request");
        expect(jobInsertsOn(database)).toEqual([]);
        expect(driver.sentMails).toEqual([]);
    });

    test.each([
        ["committed"],
        ["rolled back"],
    ] as const)("from work a settled transaction left running once it %s, the queue refuses the mail as a push that came too late, naming that transaction's connection, and stores nothing", async (settledOutcome) =>
    {
        const database = boundDatabase();
        const { mail, driver } = await bootMailWithDatabaseQueueOver(database);
        const transactionSettled = Promise.withResolvers<void>();
        const startedInside: LeftRunningWork<unknown>[] = [];
        const startQueueingLeftRunning = async (): Promise<void> =>
        {
            startedInside.push(LeftRunningWork.startAfter(
                transactionSettled.promise,
                async () => await FailureCapture.rejection(
                    async () => await mail.to("ada@example.test").queue({ subject: "Left running", text: "body" }),
                    TransactionSettledError
                )
            ));

            if (settledOutcome === "rolled back")
            {
                throw new Error("the transaction's own work failed");
            }
        };

        if (settledOutcome === "committed")
        {
            await database.manager.connection().transaction(startQueueingLeftRunning);
        }
        else
        {
            await FailureCapture.rejection(async () => await database.manager.connection().transaction(startQueueingLeftRunning));
        }

        transactionSettled.resolve();

        expect(startedInside).toHaveLength(1);
        expect(await startedInside[0]?.settled).toMatchObject({ connectionName: "primary", settledOutcome: settledOutcome, work: "queue push" });
        expect(jobInsertsOn(database)).toEqual([]);
        expect(driver.sentMails).toEqual([]);
    });

    test("the same application queues a mail when no transaction is open, and in a request once its handle has settled, so the refusals above are the queue's and not a fault of its wiring", async () =>
    {
        const database = boundDatabase();
        const { mail, driver } = await bootMailWithDatabaseQueueOver(database);

        await mail.to("ada@example.test").queue({ subject: "Queued", text: "body" });
        await runInTestRequestScope(async () =>
        {
            const handle = await database.manager.connection().beginTransaction();

            await handle.rollback();
            await mail.to("ada@example.test").queue({ subject: "After the handle", text: "body" });
        });

        expect(jobInsertsOn(database)).toHaveLength(2);
        expect(driver.sentMails).toEqual([]);
    });
});
