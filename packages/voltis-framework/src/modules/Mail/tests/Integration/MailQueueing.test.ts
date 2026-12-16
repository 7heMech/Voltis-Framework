import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { fileURLToPath } from "node:url";

import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { RequestScopeEndedError } from "#voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { Backoff } from "#voltis/modules/Job/Backoff";
import { JobTimedOutError } from "#voltis/modules/Job/Errors/JobTimedOutError";
import { JobWorkerLostError } from "#voltis/modules/Job/Errors/JobWorkerLostError";
import { FrameworkJobRegistry } from "#voltis/modules/Job/FrameworkJobRegistry";
import type { JobKernel } from "#voltis/modules/Job/JobKernel";
import { JobPayloadCodec } from "#voltis/modules/Job/Payload/JobPayloadCodec";
import type { JobAttemptRequest } from "#voltis/modules/Job/Types/JobAttemptRequest";
import type { JobPayloadValue } from "#voltis/modules/Job/Types/JobPayloadValue";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import type { LogRecord } from "#voltis/modules/Logging/LogRecord";
import type { MailQueueConfig } from "#voltis/modules/Mail/Config/MailConfig";
import { InvalidMailClassError } from "#voltis/modules/Mail/Errors/InvalidMailClassError";
import { InvalidMailHeaderError } from "#voltis/modules/Mail/Errors/InvalidMailHeaderError";
import { InvalidMailQueueOptionError } from "#voltis/modules/Mail/Errors/InvalidMailQueueOptionError";
import { MailClosedError } from "#voltis/modules/Mail/Errors/MailClosedError";
import { MailContentError } from "#voltis/modules/Mail/Errors/MailContentError";
import { MailRejectedError } from "#voltis/modules/Mail/Errors/MailRejectedError";
import { MailTransportError } from "#voltis/modules/Mail/Errors/MailTransportError";
import { QueuedMailPayloadError } from "#voltis/modules/Mail/Errors/QueuedMailPayloadError";
import { UnknownMailerError } from "#voltis/modules/Mail/Errors/UnknownMailerError";
import { UnqueueableMailError } from "#voltis/modules/Mail/Errors/UnqueueableMailError";
import { DeliverQueuedMailJob } from "#voltis/modules/Mail/FrameworkJobs/DeliverQueuedMailJob";
import { DeliverQueuedMailOnceJob } from "#voltis/modules/Mail/FrameworkJobs/DeliverQueuedMailOnceJob";
import { QueuedMailExceptionHandler } from "#voltis/modules/Mail/FrameworkJobs/QueuedMailExceptionHandler";
import type { MailDispatcher } from "#voltis/modules/Mail/Internal/MailDispatcher";
import { MailAttachment } from "#voltis/modules/Mail/MailAttachment";
import { MailManager } from "#voltis/modules/Mail/MailManager";
import type { InlineMail } from "#voltis/modules/Mail/Types/InlineMail";
import type { MailClass } from "#voltis/modules/Mail/Types/MailClass";
import type { MailQueueOptions } from "#voltis/modules/Mail/Types/MailQueueOptions";
import type { NoMailProps } from "#voltis/modules/Mail/Types/NoMailProps";
import type { QueuedMailData } from "#voltis/modules/Mail/Types/QueuedMailData";
import type { QueueConfigShape } from "#voltis/modules/Queue/Config/QueueConfig";
import { FrameworkJobQueue } from "#voltis/modules/Queue/FrameworkJobs/FrameworkJobQueue";
import { QueueManager } from "#voltis/modules/Queue/QueueManager";
import { QueueSettings } from "#voltis/modules/Queue/QueueSettings";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScannedFixtureTree } from "#voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { FakeDatabase } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import { JobKernelHarness } from "#voltis/modules/Testing/Internal/Job/JobKernelHarness";
import { flushTestLogger, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { MailTestWiring } from "#voltis/modules/Testing/Internal/Mail/MailTestWiring";
import type { MailTestWiringOptions } from "#voltis/modules/Testing/Internal/Mail/MailTestWiring";
import type { RecordedFrameworkPush } from "#voltis/modules/Testing/Internal/Queue/RecordingFrameworkJobQueue";
import { TestQueuedMails } from "#voltis/modules/Testing/Internal/Mail/TestQueuedMails";
import { runInEndingTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { PrototypeSafeJson } from "#voltis/modules/Utilities/PrototypeSafeJson/PrototypeSafeJson";
import { html } from "#voltis/modules/View/Helpers/html";
import { QueueingBrokenSubjectMail, QueueingSubjectFailure } from "../fixtures/mail-classes-app/modules/Queueing/Application/Mail/QueueingBrokenSubjectMail";
import { QueueingDigestMail } from "../fixtures/mail-classes-app/modules/Queueing/Application/Mail/QueueingDigestMail";
import { QueueingNoAttemptsMail } from "../fixtures/mail-classes-app/modules/Queueing/Application/Mail/QueueingNoAttemptsMail";
import { QueueingReceiptMail } from "../fixtures/mail-classes-app/modules/Queueing/Application/Mail/QueueingReceiptMail";
import { QueueingAttemptNote } from "../fixtures/mail-classes-app/modules/Queueing/Application/Services/QueueingAttemptNote";
import { QueueingBuildLog } from "../fixtures/mail-classes-app/modules/Queueing/Application/Services/QueueingBuildLog";

/**
 * A queued mail, from the `queue()` call to the delivery that sends it.
 *
 * `queue()` checks everything that can be checked where it is called,
 * and hands the queue one of the framework's two delivery jobs, on a
 * queue of the application's, with the mail as plain data: a mail
 * class's key and props, or an inline mail's subject and text. Nothing
 * is built or sent there. A delivery builds the mail in its own scope
 * and sends it, and a mail that will not be tried again is reported as
 * failed once, by the job's `failed()` hook.
 *
 * The cases here run on a queue that records what it is handed, on the
 * job runtime directly, and on a real queue manager's `sync` connection.
 * A worker, and the database connection's rows, belong to the live tier.
 */

const MAIL_CLASSES_APP_PATH: string = fileURLToPath(new URL("../fixtures/mail-classes-app", import.meta.url));

const DELIVERY_JOB_KEY: string = "voltis#DeliverQueuedMailJob";

const DELIVERY_ONCE_JOB_KEY: string = "voltis#DeliverQueuedMailOnceJob";

/** The id of the job a report of a failed queued mail names. */
const REPORTED_JOB_ID: string = "0190f000-0000-7000-8000-000000000001";

/** Two sync connections, since one of the tree's mail classes declares the second as its own. */
const SYNC_QUEUE_CONFIG: QueueConfigShape = {
    default: "sync",
    connections: {
        sync: { driver: "sync" },
        reports: { driver: "sync" },
    },
};

/** A Mail module whose delivery jobs the job runtime can run, with the runtime. */
type MailOverJobRuntime = {
    readonly wiring: MailTestWiring;
    readonly dispatcher: MailDispatcher;
    readonly kernel: JobKernel;
};

/** A Mail module that queues through a real queue manager's sync connection. */
type MailOverSyncQueue = {
    readonly wiring: MailTestWiring;
    readonly queues: QueueManager;
};

/** What a case throws from a transaction's callback to roll it back. */
class RollbackRequested extends Error
{
    public constructor()
    {
        super("The case asked for a rollback.");
        this.name = "RollbackRequested";
    }
}

/** A class the queue cannot store an instance of. */
class OrderRecord
{
    public constructor(public readonly orderId: string) {}
}

let mailClassesTree: ScannedFixtureTree;
let restoreLogger: () => void = () => {};
let logTransport: CapturingTransport;

const fakeDatabases: FakeDatabase[] = [];

/** A fake database the case's teardown releases. */
function newFakeDatabase(): FakeDatabase
{
    const fakeDatabase = FakeDatabase.create();

    fakeDatabases.push(fakeDatabase);

    return fakeDatabase;
}

/**
 * A fresh container of the scanned tree, with the dependency its queued
 * mail classes take bound as request-scoped: one for each scope a mail
 * is built in.
 */
function scannedContainer(): ServiceContainer
{
    const container = mailClassesTree.createContainer();

    container.requestScoped(QueueingAttemptNote, QueueingAttemptNote);

    return container;
}

/** A Mail module over the scanned tree whose queue records what it is handed, and runs nothing. */
async function mailOverRecordingQueue(options: Omit<MailTestWiringOptions, "container" | "withQueue"> = {}): Promise<MailTestWiring>
{
    return await MailTestWiring.create({ ...options, container: scannedContainer(), withQueue: true });
}

/**
 * Gives the two delivery jobs and their exception handler the framework
 * factories the Mail module gives them at boot, and registers the jobs
 * as the framework's own.
 */
function registerDeliveryJobs(wiring: MailTestWiring, frameworkJobs: FrameworkJobRegistry): void
{
    const dispatcher = MailManager.dispatcherOf(wiring.manager);

    wiring.container.registerFrameworkTransientFactory(
        QueuedMailExceptionHandler,
        () => new QueuedMailExceptionHandler(),
        "QueuedMailExceptionHandler"
    );

    // The container only uses these classes as lookup tokens and never
    // calls `new` on them; the casts bridge the strict variance on the
    // constructor signatures.
    wiring.container.registerFrameworkTransientFactory(
        DeliverQueuedMailJob as unknown as ServiceConstructor<DeliverQueuedMailJob>,
        () => new DeliverQueuedMailJob(dispatcher),
        "DeliverQueuedMailJob"
    );

    wiring.container.registerFrameworkTransientFactory(
        DeliverQueuedMailOnceJob as unknown as ServiceConstructor<DeliverQueuedMailOnceJob>,
        () => new DeliverQueuedMailOnceJob(dispatcher),
        "DeliverQueuedMailOnceJob"
    );

    frameworkJobs.register(wiring.container, DeliverQueuedMailJob, "DeliverQueuedMailJob");
    frameworkJobs.register(wiring.container, DeliverQueuedMailOnceJob, "DeliverQueuedMailOnceJob");
}

/** A Mail module over the scanned tree, and a job runtime that runs its delivery jobs as a worker's does. */
async function mailOverJobRuntime(options: Omit<MailTestWiringOptions, "container" | "withQueue"> = {}): Promise<MailOverJobRuntime>
{
    const wiring = await mailOverRecordingQueue(options);
    const frameworkJobs = new FrameworkJobRegistry();

    registerDeliveryJobs(wiring, frameworkJobs);

    return {
        wiring: wiring,
        dispatcher: MailManager.dispatcherOf(wiring.manager),
        kernel: JobKernelHarness.kernelOver(wiring.container, { frameworkJobs: frameworkJobs }),
    };
}

/**
 * A Mail module over the scanned tree that queues through a real queue
 * manager, whose every connection runs a job at once, in the call that
 * queues it. Given a fake database, the container holds its manager, so
 * the queue sees the transactions around a call.
 */
async function mailOverSyncQueue(
    database: FakeDatabase | null = null,
    queueConfig: QueueConfigShape = SYNC_QUEUE_CONFIG
): Promise<MailOverSyncQueue>
{
    const container = scannedContainer();
    const frameworkJobs = new FrameworkJobRegistry();
    const queues = new QueueManager(QueueSettings.fromConfig(queueConfig, false, null), container, frameworkJobs);

    queues.connectJobKernel(JobKernelHarness.kernelOver(container, { frameworkJobs: frameworkJobs }));
    container.registerFrameworkSingleton(FrameworkJobQueue, queues.connectFrameworkJobs(), "FrameworkJobQueue");

    const wiring = await MailTestWiring.create({ container: container, ...(database === null ? {} : { database: database }) });

    registerDeliveryJobs(wiring, frameworkJobs);

    return { wiring: wiring, queues: queues };
}

/** The one job the queue was handed; fails naming how many it was handed otherwise. */
function onlyPushOf(wiring: MailTestWiring): RecordedFrameworkPush
{
    const pushes = wiring.pushes;

    if (pushes.length !== 1)
    {
        throw new Error(`expected exactly one job handed to the queue, but ${pushes.length} were`);
    }

    return pushes[0] as RecordedFrameworkPush;
}

/** The mail a push carries, read as the queue stores it. */
function queuedMailOf(push: RecordedFrameworkPush): QueuedMailData
{
    return push.payload as QueuedMailData;
}

/** A payload as a queue's row holds it: encoded for the queue, then through JSON, as a table stores it. */
function asStoredInARow(payload: unknown): JobPayloadValue
{
    return PrototypeSafeJson.parse<JobPayloadValue>(JSON.stringify(JobPayloadCodec.encode(payload)));
}

/** One attempt at the delivery job registered under `jobKey`, carrying `queuedMail`. */
function deliveryAttempt(jobKey: string, queuedMail: unknown, overrides: Partial<JobAttemptRequest> = {}): JobAttemptRequest
{
    return JobKernelHarness.attemptAt(jobKey, { kind: "framework", payload: asStoredInARow(queuedMail), ...overrides });
}

/**
 * A queued inline mail as the queue stores it, with a custom header, a
 * named recipient and a copied one, and `overrides` over it.
 */
function storedInlineMail(overrides: Partial<QueuedMailData> = {}): QueuedMailData
{
    return TestQueuedMails.inline({
        mail: { kind: "inline", subject: "Stored subject", text: "Stored body", headers: { "X-Campaign": "spring" } },
        to: [{ address: "ada@example.test", name: "Ada" }],
        cc: [{ address: "copied@example.test", name: null }],
        ...overrides,
    });
}

/** A queued mail class of the scanned tree as the queue stores it, under the key the scan gave it, to a named recipient. */
function storedMailClass(className: string, props: object, overrides: Partial<QueuedMailData> = {}): QueuedMailData
{
    return TestQueuedMails.ofClass(mailClassesTree.classKeyOf(className), className, props, {
        to: [{ address: "ada@example.test", name: "Ada" }],
        ...overrides,
    });
}

/** An attempt's number and signal, as a delivery job hands them to the dispatcher. */
function attemptNumbered(attemptNumber: number, signal: AbortSignal = new AbortController().signal): { readonly number: number; readonly signal: AbortSignal }
{
    return { number: attemptNumber, signal: signal };
}

/** The error records logged on the Mail channel since the case began, once the logger has written them. */
async function errorRecordsOnTheMailChannel(): Promise<readonly LogRecord[]>
{
    await flushTestLogger();

    return logTransport.records().filter((record) => record.channel === "Mail" && record.level === LogLevel.ERROR);
}

/** What `work` rejected with, or `null` when it resolved. */
async function rejectionOf(work: () => Promise<unknown>): Promise<unknown>
{
    return await work().then(() => null, (rejection: unknown) => rejection);
}

beforeAll(async () =>
{
    mailClassesTree = await ScannedFixtureTree.scan(MAIL_CLASSES_APP_PATH);
});

beforeEach(() =>
{
    const capturingLogger = installCapturingLogger();

    restoreLogger = capturingLogger.restore;
    logTransport = capturingLogger.transport;
    QueueingBuildLog.clear();
    QueueingAttemptNote.resetNumbering();
});

afterEach(async () =>
{
    for (const fakeDatabase of fakeDatabases.splice(0))
    {
        await fakeDatabase.release();
    }

    restoreLogger();
});

describe("queue() — what the queue is handed", () =>
{
    test("an inline mail goes to a queue of the application's as the job that runs once, stored as its checked subject, text and headers, with its sender already settled", async () =>
    {
        const wiring = await mailOverRecordingQueue();

        await wiring.manager
            .to({ address: "ada@example.test", name: "Ada" })
            .cc("copied@example.test")
            .bcc("hidden@example.test")
            .replyTo("support@example.test")
            .queue({ subject: " Hello\nthere ", text: "The body.", headers: { "X-Campaign": "spring" } });

        const push = onlyPushOf(wiring);

        expect(push.route).toBe("application-queue");
        expect(push.jobName).toBe("DeliverQueuedMailOnceJob");
        expect(push.options).toEqual({});
        expect(queuedMailOf(push)).toEqual({
            version: 1,
            messageId: expect.stringMatching(/^<[0-9a-f-]{36}@example\.test>$/),
            mailer: "primary",
            mail: { kind: "inline", subject: "Hello there", text: "The body.", headers: { "X-Campaign": "spring" } },
            to: [{ address: "ada@example.test", name: "Ada" }],
            cc: [{ address: "copied@example.test", name: null }],
            bcc: [{ address: "hidden@example.test", name: null }],
            replyTo: [{ address: "support@example.test", name: null }],
            from: { address: "hello@example.test", name: "Example" },
        });
    });

    test("a mail class is stored as the key the container finds it by, its name and its props, and is not built where queue() is called", async () =>
    {
        const wiring = await mailOverRecordingQueue();

        await wiring.manager.to("ada@example.test").queue(QueueingReceiptMail, { orderId: "A-1" });

        const queuedMail = queuedMailOf(onlyPushOf(wiring));

        expect(queuedMail.mail).toEqual({
            kind: "class",
            classKey: mailClassesTree.classKeyOf("QueueingReceiptMail"),
            className: "QueueingReceiptMail",
            props: { orderId: "A-1" },
        });
        expect(QueueingBuildLog.builds).toEqual([]);
    });

    test("a mail class's sender is left to the delivery unless the call names one, and a reply address the call names is stored", async () =>
    {
        const wiring = await mailOverRecordingQueue();

        await wiring.manager.to("ada@example.test").queue(QueueingReceiptMail, { orderId: "A-1" });
        await wiring.manager
            .to("ada@example.test")
            .from({ address: "billing@example.test", name: "Billing" })
            .replyTo("support@example.test")
            .queue(QueueingReceiptMail, { orderId: "A-2" });

        expect(wiring.pushes.map((push) => [queuedMailOf(push).from, queuedMailOf(push).replyTo])).toEqual([
            [null, []],
            [{ address: "billing@example.test", name: "Billing" }, [{ address: "support@example.test", name: null }]],
        ]);
    });

    test("a mail class queued with no props is stored with none, as an empty object", async () =>
    {
        const wiring = await mailOverRecordingQueue();

        await wiring.manager.to("ada@example.test").queue(QueueingDigestMail as unknown as MailClass<NoMailProps>);

        expect(queuedMailOf(onlyPushOf(wiring)).mail).toMatchObject({ kind: "class", className: "QueueingDigestMail", props: {} });
    });

    test("nothing is sent and no event is dispatched by queue(): both wait for the delivery", async () =>
    {
        const wiring = await mailOverRecordingQueue();

        await wiring.manager.to("ada@example.test").queue({ subject: "Later", text: "body" });
        await wiring.manager.to("ada@example.test").queue(QueueingReceiptMail, { orderId: "A-1" });

        expect(wiring.driver().sentMails).toEqual([]);
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("each queued mail is given a message id of its own where it is queued, on the configured sender's domain whoever the call says the mail is from", async () =>
    {
        const wiring = await mailOverRecordingQueue();

        await wiring.manager.to("ada@example.test").queue({ subject: "First", text: "body" });
        await wiring.manager.to("ada@example.test").from("billing@accounts.example.test").queue({ subject: "Second", text: "body" });

        const messageIds = wiring.pushes.map((push) => queuedMailOf(push).messageId);

        expect(new Set(messageIds).size).toBe(2);
        expect(messageIds.every((messageId) => /^<[0-9a-f-]{36}@example\.test>$/.test(messageId))).toBe(true);
    });

    test("the mailer the call was made on is the mailer the delivery will send through", async () =>
    {
        const wiring = await mailOverRecordingQueue();

        await wiring.manager.mailer("secondary").to("ada@example.test").queue({ subject: "Through the second", text: "body" });

        expect(queuedMailOf(onlyPushOf(wiring)).mailer).toBe("secondary");
    });

    test("a call asking for more than one attempt is handed over as the job that retries, with every option it named passed on", async () =>
    {
        const wiring = await mailOverRecordingQueue();
        const options: MailQueueOptions = {
            maxAttempts: 3,
            queue: "mail",
            connection: "database",
            delay: Duration.ofMinutes(10),
            backoff: Backoff.fixed(Duration.ofSeconds(30)),
        };

        await wiring.manager.to("ada@example.test").queue({ subject: "Retried", text: "body" }, options);

        const push = onlyPushOf(wiring);

        expect(push.jobName).toBe("DeliverQueuedMailJob");
        expect(push.route).toBe("application-queue");
        expect(push.options).toEqual(options);
    });

    test("a mail class's own declarations are what the queue is handed when the call names none: its queue, connection, delay, backoff, time limit and attempts", async () =>
    {
        const wiring = await mailOverRecordingQueue();

        await wiring.manager.to("ada@example.test").queue(QueueingDigestMail, { week: 48 });

        const push = onlyPushOf(wiring);

        expect(push.jobName).toBe("DeliverQueuedMailJob");
        expect(push.options).toEqual({
            queue: "digests",
            connection: "reports",
            delay: QueueingDigestMail.delay,
            backoff: QueueingDigestMail.backoff,
            timeout: QueueingDigestMail.timeout,
            maxAttempts: 3,
        });
    });

    test("a call asking for one attempt of a class that declares three is handed over as the job that runs once, which needs no attempts option", async () =>
    {
        const wiring = await mailOverRecordingQueue();

        await wiring.manager.to("ada@example.test").queue(QueueingDigestMail, { week: 48 }, { maxAttempts: 1, queue: "urgent" });

        const push = onlyPushOf(wiring);

        expect(push.jobName).toBe("DeliverQueuedMailOnceJob");
        expect(push.options).toMatchObject({ queue: "urgent", connection: "reports" });
        expect(push.options).not.toHaveProperty("maxAttempts");
    });

    test("the queue block of config/mail.ts fills what the call and the class leave out", async () =>
    {
        const configuredBackoff = Backoff.fixed(Duration.ofMinutes(5));
        const queueConfig: MailQueueConfig = { connection: "database", queue: "mail", maxAttempts: 2, backoff: configuredBackoff };
        const wiring = await mailOverRecordingQueue({ mail: { queue: queueConfig } });

        await wiring.manager.to("ada@example.test").queue({ subject: "Configured", text: "body" });

        const push = onlyPushOf(wiring);

        expect(push.jobName).toBe("DeliverQueuedMailJob");
        expect(push.options).toEqual({ connection: "database", queue: "mail", maxAttempts: 2, backoff: configuredBackoff });
    });
});

describe("queue() — a mail the queue cannot carry is refused where it is called", () =>
{
    test.each([
        [
            "an HTML body",
            { subject: "Inline", html: html`<p>Hello</p>` } as unknown as InlineMail,
            "inline-html-body",
            "an inline mail with an HTML body cannot be stored in the queue.",
        ],
        [
            "an HTML body beside a text body",
            { subject: "Inline", text: "Hello", html: html`<p>Hello</p>` } as unknown as InlineMail,
            "inline-html-body",
            "Give the mail a class, which the worker builds, or queue it with a text body alone.",
        ],
        [
            "an attachment",
            { subject: "Inline", text: "See attached", attachments: [MailAttachment.fromBytes(new Uint8Array(1), { name: "a.txt", mediaType: "text/plain" })] },
            "inline-attachments",
            "an inline mail's attachments cannot be stored in the queue.",
        ],
        [
            "attachments that are not a list",
            { subject: "Inline", text: "See attached", attachments: "report.pdf" } as unknown as InlineMail,
            "inline-attachments",
            "an inline mail's attachments cannot be stored in the queue.",
        ],
        [
            "no text body",
            { subject: "Inline" },
            "inline-no-text-body",
            "this one has no text body. Give it a text body.",
        ],
        [
            "a text body of null",
            { subject: "Inline", text: null } as unknown as InlineMail,
            "inline-no-text-body",
            "this one has no text body. Give it a text body.",
        ],
    ] as const)("an inline mail with %s is refused as UnqueueableMailError, and the queue is handed nothing", async (_description, inlineMail, reason, explanation) =>
    {
        const wiring = await mailOverRecordingQueue();
        const refusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").queue(inlineMail as InlineMail),
            UnqueueableMailError
        );

        expect(refusal.reason).toBe(reason);
        expect(refusal.code).toBe("mail-unqueueable");
        expect(refusal.message).toStartWith(`${refusal.mailName} cannot be queued: `);
        expect(refusal.message).toContain(explanation);
        expect(wiring.pushes).toEqual([]);
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test.each([
        ["an instance of a class", { order: new OrderRecord("A-1") }, "props.order"],
        ["bytes", { orderId: "A-1", scan: new Uint8Array(4) }, "props.scan"],
        ["a function", { orderId: "A-1", onSent: (): void => {} }, "props.onSent"],
        ["a value nested in a list", { orderId: "A-1", lines: [{ sku: "X" }, { sku: new OrderRecord("X") }] }, "props.lines[1].sku"],
    ] as const)("props holding %s are refused as props-not-plain-data, naming where the value is and what to pass instead", async (_description, props, refusedPath) =>
    {
        const wiring = await mailOverRecordingQueue();
        const refusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").queue(QueueingReceiptMail, props as unknown as { orderId: string }),
            UnqueueableMailError
        );

        expect(refusal.reason).toBe("props-not-plain-data");
        expect(refusal.message).toContain(`The value at ${refusedPath} is none of these.`);
        expect(refusal.message).toContain("Pass an id and load the rest in the mail class, or send the mail now with send().");
        expect(refusal.message).not.toContain("payload");
        expect(refusal.cause).toBeDefined();
        expect(wiring.pushes).toEqual([]);
        expect(QueueingBuildLog.builds).toEqual([]);
    });

    test("props of plain data are accepted as they are: text, numbers, booleans, null, lists and nested objects", async () =>
    {
        const wiring = await mailOverRecordingQueue();
        const props = { orderId: "A-1", total: 12.5, paid: true, coupon: null, lines: [{ sku: "X", quantity: 2 }] };

        await wiring.manager.to("ada@example.test").queue(QueueingReceiptMail, props);

        expect(queuedMailOf(onlyPushOf(wiring)).mail).toMatchObject({ props: props });
    });

    test("an inline mail is built once where it is queued, so a text body that is empty, a header the framework writes itself and an empty subject are each refused there", async () =>
    {
        const wiring = await mailOverRecordingQueue();

        const emptyText = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").queue({ subject: "Inline", text: "   " }),
            MailContentError
        );
        const frameworkHeader = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").queue({ subject: "Inline", text: "body", headers: { Bcc: "spy@example.test" } }),
            InvalidMailHeaderError
        );
        const emptySubject = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").queue({ subject: "  ", text: "body" }),
            MailContentError
        );

        expect(emptyText.problem).toBe("invalid-text-body");
        expect(frameworkHeader.headerName).toBe("Bcc");
        expect(emptySubject.problem).toBe("empty-subject");
        expect(wiring.pushes).toEqual([]);
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("a mail class queued for nobody is refused as no-recipient where it is queued", async () =>
    {
        const wiring = await mailOverRecordingQueue();
        const refusal = await FailureCapture.rejection(
            async () => await wiring.manager.to([]).queue(QueueingReceiptMail, { orderId: "A-1" }),
            MailContentError
        );

        expect(refusal.problem).toBe("no-recipient");
        expect(wiring.pushes).toEqual([]);
    });
});

describe("queue() — an option outside what a queued mail takes is refused where it is called", () =>
{
    test.each([
        ["no attempts", { maxAttempts: 0 }, "maxAttempts"],
        ["a fraction of an attempt", { maxAttempts: 1.5 }, "maxAttempts"],
        ["the framework's own queue as a name", { queue: "voltis" }, "queue"],
        ["a queue name with a space", { queue: "two words" }, "queue"],
        ["a connection name that is empty", { connection: "  " }, "connection"],
        ["a delay that is a number, not a Duration", { delay: 5 }, "delay"],
        ["a delay of a month, which has no fixed length", { delay: Duration.ofMonths(1) }, "delay"],
        ["a backoff's plain data, not a Backoff", { backoff: { kind: "fixed", everyMs: 1_000 } }, "backoff"],
    ] as const)("%s is refused as InvalidMailQueueOptionError, naming the option and the mail", async (_description, options, option) =>
    {
        const wiring = await mailOverRecordingQueue();
        const refusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").queue({ subject: "Inline", text: "body" }, options as unknown as MailQueueOptions),
            InvalidMailQueueOptionError
        );

        expect(refusal.option).toBe(option);
        expect(refusal.code).toBe("mail-queue-option-invalid");
        expect(refusal.message).toStartWith(`${refusal.mailName} cannot be queued: its '${option}' option `);
        expect(refusal.message).not.toContain("DeliverQueuedMail");
        expect(wiring.pushes).toEqual([]);
    });

    test.each([
        ["onLeaseLost", { onLeaseLost: "retry" }],
        ["timeout, which only a mail class declares", { timeout: Duration.ofSeconds(5) }],
        ["an option nobody declares", { priority: 1 }],
    ] as const)("%s is refused as not an option of a queued mail, with the options queue() takes", async (_description, options) =>
    {
        const wiring = await mailOverRecordingQueue();
        const refusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").queue({ subject: "Inline", text: "body" }, options as unknown as MailQueueOptions),
            InvalidMailQueueOptionError
        );

        expect(refusal.option).toBe(Object.keys(options)[0] as string);
        expect(refusal.message).toContain("is not an option of a queued mail. queue() takes delay, queue, connection, maxAttempts and backoff.");
        expect(wiring.pushes).toEqual([]);
    });

    test.each([
        ["text", "soon"],
        ["null", null],
        ["a list", [{ delay: Duration.ofSeconds(5) }]],
        ["a number", 3],
    ] as const)("options given as %s are refused as 'options', which must be an object", async (_description, options) =>
    {
        const wiring = await mailOverRecordingQueue();
        const refusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").queue({ subject: "Inline", text: "body" }, options as unknown as MailQueueOptions),
            InvalidMailQueueOptionError
        );

        expect(refusal.option).toBe("options");
        expect(refusal.message).toContain("must be an object, such as { delay: Duration.ofMinutes(10) }.");
        expect(wiring.pushes).toEqual([]);
    });

    test("a value the mail class declares outside its domain is refused on every queue() of it, and the refusal says the value is the class's", async () =>
    {
        const wiring = await mailOverRecordingQueue();
        const refusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").queue(QueueingNoAttemptsMail),
            InvalidMailQueueOptionError
        );
        const refusalDespiteTheCall = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").queue(QueueingNoAttemptsMail, {}, { maxAttempts: 2 }),
            InvalidMailQueueOptionError
        );

        expect(refusal.option).toBe("maxAttempts");
        expect(refusal.mailName).toContain("QueueingNoAttemptsMail");
        expect(refusal.message).toContain("its 'maxAttempts' option (declared on its class) ");
        expect(refusalDespiteTheCall.message).toContain("(declared on its class) ");
        expect(wiring.pushes).toEqual([]);
    });

    test("an option is judged before the mail is: a refused option on an inline mail the queue could not carry is refused for the option", async () =>
    {
        const wiring = await mailOverRecordingQueue();

        await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").queue(
                { subject: "Inline", html: html`<p>Hello</p>` } as unknown as InlineMail,
                { maxAttempts: 0 }
            ),
            InvalidMailQueueOptionError
        );
    });
});

describe("queue() — after the module has shut down, and from work that outlived its request", () =>
{
    test("after the module's shutdown has closed the mailers, queue() is refused as MailClosedError and the queue is handed nothing", async () =>
    {
        const wiring = await mailOverRecordingQueue();

        await wiring.manager.close();

        const refusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").queue(QueueingReceiptMail, { orderId: "A-1" }),
            MailClosedError
        );

        expect(refusal.mailName).toContain("QueueingReceiptMail");
        expect(wiring.pushes).toEqual([]);
    });

    test("work a request left running cannot queue a mail once the request has ended", async () =>
    {
        const wiring = await mailOverRecordingQueue();
        let queuedAfterTheRequest: Promise<unknown> = Promise.resolve(null);

        await runInEndingTestRequestScope(async () =>
        {
            queuedAfterTheRequest = (async (): Promise<unknown> =>
            {
                await Bun.sleep(20);

                return await rejectionOf(async () => await wiring.manager.to("ada@example.test").queue({ subject: "Too late", text: "body" }));
            })();
        });

        expect(await queuedAfterTheRequest).toBeInstanceOf(RequestScopeEndedError);
        expect(wiring.pushes).toEqual([]);
    });
});

describe("a delivery — building and sending a stored mail", () =>
{
    test("a stored inline mail is sent as it was stored: its message id, subject, text, headers and recipients, from the configured sender when it stored none", async () =>
    {
        const { wiring, dispatcher } = await mailOverJobRuntime();
        const storedMail = storedInlineMail();

        await dispatcher.deliverQueuedMail(storedMail, attemptNumbered(1));

        expect(wiring.driver().sentMails).toHaveLength(1);
        expect(wiring.driver().sentMails[0]).toMatchObject({
            messageId: storedMail.messageId,
            subject: "Stored subject",
            text: "Stored body",
            html: null,
            headers: [{ name: "X-Campaign", value: "spring" }],
            to: [{ address: "ada@example.test", name: "Ada" }],
            cc: [{ address: "copied@example.test", name: null }],
            from: { address: "hello@example.test", name: "Example" },
        });
        expect(wiring.events.sentEvents().map((event) => [event.messageId, event.mailClass, event.subject])).toEqual([
            [storedMail.messageId, null, "Stored subject"],
        ]);
    });

    test("a stored sender and reply address are the ones the mail is sent with", async () =>
    {
        const { wiring, dispatcher } = await mailOverJobRuntime();

        await dispatcher.deliverQueuedMail(
            storedInlineMail({
                from: { address: "billing@example.test", name: "Billing" },
                replyTo: [{ address: "support@example.test", name: null }],
            }),
            attemptNumbered(1)
        );

        expect(wiring.driver().sentMails[0]).toMatchObject({
            from: { address: "billing@example.test", name: "Billing" },
            replyTo: [{ address: "support@example.test", name: null }],
        });
    });

    test("the mailer the mail was queued for is the one it is sent through", async () =>
    {
        const { wiring, dispatcher } = await mailOverJobRuntime();

        await dispatcher.deliverQueuedMail(storedInlineMail({ mailer: "secondary" }), attemptNumbered(1));

        expect(wiring.driver("secondary").sentMails).toHaveLength(1);
        expect(wiring.driver("primary").sentMails).toEqual([]);
    });

    test("the attempt's own signal reaches the driver, so a send that runs past the attempt's time can be stopped", async () =>
    {
        const { wiring, dispatcher } = await mailOverJobRuntime();
        const attemptSignal = new AbortController().signal;

        await dispatcher.deliverQueuedMail(storedInlineMail(), attemptNumbered(2, attemptSignal));

        expect(wiring.driver().handOvers.map((handOver) => handOver.signal)).toEqual([attemptSignal]);
    });

    test("a stored mail class is built by the delivery from its key and props, and its event names the class", async () =>
    {
        const { wiring, dispatcher } = await mailOverJobRuntime();

        await dispatcher.deliverQueuedMail(storedMailClass("QueueingReceiptMail", { orderId: "A-7" }), attemptNumbered(1));

        expect(wiring.driver().sentMails.map((mail) => [mail.subject, mail.text])).toEqual([
            ["Receipt for order A-7", "Thank you for order A-7."],
        ]);
        expect(QueueingBuildLog.builds.map((build) => build.mailName)).toEqual(["QueueingReceiptMail"]);
        expect(wiring.events.sentEvents().map((event) => event.mailClass)).toEqual(["QueueingReceiptMail"]);
    });

    test("run by the job runtime, each attempt builds the mail class in a job scope of its own, with a request-scoped dependency made for that attempt alone", async () =>
    {
        const { wiring, kernel } = await mailOverJobRuntime();
        const storedMail = storedMailClass("QueueingReceiptMail", { orderId: "A-7" });

        const first = await kernel.runAttempt(deliveryAttempt(DELIVERY_JOB_KEY, storedMail, { attempt: 1 }));
        const second = await kernel.runAttempt(deliveryAttempt(DELIVERY_JOB_KEY, storedMail, { attempt: 2 }));

        expect([first.outcome, second.outcome]).toEqual(["finished", "finished"]);
        expect(QueueingBuildLog.builds).toEqual([
            { mailName: "QueueingReceiptMail", scopeChannel: "job", attemptNoteNumber: 1 },
            { mailName: "QueueingReceiptMail", scopeChannel: "job", attemptNoteNumber: 2 },
        ]);
        expect(wiring.driver().sentMails).toHaveLength(2);
    });

    test("run by the job runtime, the driver is handed a signal for the attempt", async () =>
    {
        const { wiring, kernel } = await mailOverJobRuntime();

        await kernel.runAttempt(deliveryAttempt(DELIVERY_ONCE_JOB_KEY, storedInlineMail()));

        expect(wiring.driver().handOvers).toHaveLength(1);
        expect(wiring.driver().handOvers[0]?.signal).toBeInstanceOf(AbortSignal);
    });

    test("a stored key that no longer loads a class is refused as no-longer-found, naming the class the row was queued as, and nothing is sent", async () =>
    {
        const { wiring, dispatcher } = await mailOverJobRuntime();
        const storedMail = storedInlineMail({
            mail: { kind: "class", classKey: "modules/Gone/Application/Mail/GoneMail.ts#GoneMail", className: "GoneMail", props: {} },
        });

        const refusal = await FailureCapture.rejection(
            async () => await dispatcher.deliverQueuedMail(storedMail, attemptNumbered(1)),
            InvalidMailClassError
        );

        expect(refusal.reason).toBe("no-longer-found");
        expect(refusal.className).toBe("GoneMail");
        expect(wiring.driver().sentMails).toEqual([]);
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("a stored key that loads a mail class filed under another key, as a stale class registry could, is refused as no-longer-found, and the class it loaded is never built", async () =>
    {
        const { wiring, dispatcher } = await mailOverJobRuntime();
        const digestKey = mailClassesTree.classKeyOf("QueueingDigestMail");
        const receiptMail = await wiring.container.loadConstructorByClassKey(mailClassesTree.classKeyOf("QueueingReceiptMail"));
        const loadByClassKey = wiring.container.loadConstructorByClassKey.bind(wiring.container);
        const loadingSpy = spyOn(wiring.container, "loadConstructorByClassKey").mockImplementation(async (classKey: string) =>
        {
            return classKey === digestKey ? receiptMail : await loadByClassKey(classKey);
        });

        try
        {
            const refusal = await FailureCapture.rejection(
                async () => await dispatcher.deliverQueuedMail(storedMailClass("QueueingDigestMail", { orderId: "A-7" }), attemptNumbered(1)),
                InvalidMailClassError
            );

            expect(refusal.reason).toBe("no-longer-found");
            expect(refusal.className).toBe("QueueingDigestMail");
            expect(QueueingBuildLog.builds).toEqual([]);
            expect(wiring.driver().sentMails).toEqual([]);
        }
        finally
        {
            loadingSpy.mockRestore();
        }
    });

    test("a stored key that loads a class that is not a mail class is refused by the guard a queue() call passes, since the key comes from a row", async () =>
    {
        const { wiring, dispatcher } = await mailOverJobRuntime();
        const storedMail = storedInlineMail({
            mail: {
                kind: "class",
                classKey: mailClassesTree.classKeyOf("QueueingAttemptNote"),
                className: "QueueingAttemptNote",
                props: {},
            },
        });

        const refusal = await FailureCapture.rejection(
            async () => await dispatcher.deliverQueuedMail(storedMail, attemptNumbered(1)),
            InvalidMailClassError
        );

        expect(refusal.reason).toBe("not-a-mail-class");
        expect(wiring.driver().sentMails).toEqual([]);
    });

    test("a mail queued for a mailer the config no longer declares fails as UnknownMailerError, naming the mailers there are, with nothing sent and no event", async () =>
    {
        const { wiring, dispatcher } = await mailOverJobRuntime();

        const refusal = await FailureCapture.rejection(
            async () => await dispatcher.deliverQueuedMail(storedInlineMail({ mailer: "retired" }), attemptNumbered(1)),
            UnknownMailerError
        );

        expect(refusal.mailerName).toBe("retired");
        expect(refusal.declaredMailerNames).toEqual(["primary", "secondary"]);
        expect(wiring.driver().sentMails).toEqual([]);
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("what a row holds is read as untrusted: a payload that is not a queued mail is refused as QueuedMailPayloadError before anything is built", async () =>
    {
        const { wiring, dispatcher } = await mailOverJobRuntime();

        const notAnObject = await FailureCapture.rejection(
            async () => await dispatcher.deliverQueuedMail(null, attemptNumbered(1)),
            QueuedMailPayloadError
        );
        const anotherVersion = await FailureCapture.rejection(
            async () => await dispatcher.deliverQueuedMail({ ...storedInlineMail(), version: 2 }, attemptNumbered(1)),
            QueuedMailPayloadError
        );

        expect(notAnObject.field).toBe("payload");
        expect(anotherVersion.field).toBe("version");
        expect(wiring.driver().sentMails).toEqual([]);
    });

    test("a mistake in the mail class's own code is accepted by queue(), which builds nothing, and thrown by the delivery, which reports no failure itself", async () =>
    {
        const { wiring, dispatcher } = await mailOverJobRuntime();

        await wiring.manager.to("ada@example.test").queue(QueueingBrokenSubjectMail, { orderId: "A-1" });

        const queuedMail = queuedMailOf(onlyPushOf(wiring));

        await FailureCapture.rejection(
            async () => await dispatcher.deliverQueuedMail(queuedMail, attemptNumbered(1)),
            QueueingSubjectFailure
        );

        expect(wiring.driver().sentMails).toEqual([]);
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("a send the mailer fails is thrown to the job runtime as the mailer's own error, and no failure is reported by the delivery: the mail may be tried again", async () =>
    {
        const { wiring, dispatcher } = await mailOverJobRuntime();
        const transportFailure = new MailTransportError("primary", "ECONNECTION", "the mail server could not be reached");

        wiring.driver().failNextSendWith(transportFailure);

        const thrown = await rejectionOf(async () => await dispatcher.deliverQueuedMail(storedInlineMail(), attemptNumbered(1)));

        expect(thrown).toBe(transportFailure);
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("after the module's shutdown has closed the mailers, a delivery is refused as MailClosedError", async () =>
    {
        const { wiring, dispatcher } = await mailOverJobRuntime();

        await wiring.manager.close();

        await FailureCapture.rejection(
            async () => await dispatcher.deliverQueuedMail(storedInlineMail(), attemptNumbered(1)),
            MailClosedError
        );

        expect(wiring.driver().sentMails).toEqual([]);
    });

    test("what queue() stored is what a delivery reads: a mail class queued, carried as a row holds it, and delivered arrives as the call described it", async () =>
    {
        const { wiring, dispatcher } = await mailOverJobRuntime();

        await wiring.manager
            .to({ address: "ada@example.test", name: "Ada" })
            .bcc("hidden@example.test")
            .from({ address: "billing@example.test", name: "Billing" })
            .queue(QueueingReceiptMail, { orderId: "A-9" });

        const queuedMail = queuedMailOf(onlyPushOf(wiring));

        await dispatcher.deliverQueuedMail(JobPayloadCodec.decode(asStoredInARow(queuedMail)), attemptNumbered(1));

        expect(wiring.driver().sentMails[0]).toMatchObject({
            messageId: queuedMail.messageId,
            subject: "Receipt for order A-9",
            to: [{ address: "ada@example.test", name: "Ada" }],
            bcc: [{ address: "hidden@example.test", name: null }],
            from: { address: "billing@example.test", name: "Billing" },
        });
    });
});

describe("a queued mail that will not be tried again — the report of its failure", () =>
{
    test("it is reported as one MailFailedEvent, with the id and mailer it was queued with, its class's name, its recipients and no subject", async () =>
    {
        const { wiring, dispatcher } = await mailOverJobRuntime();
        const storedMail = storedMailClass("QueueingReceiptMail", { orderId: "A-7" }, { bcc: [{ address: "hidden@example.test", name: null }] });
        const failure = new MailTransportError("primary", "ETIMEDOUT", "the mail server stopped answering");

        await dispatcher.reportQueuedMailFailure(storedMail, failure, 3, REPORTED_JOB_ID);

        expect(wiring.events.namesHeard()).toEqual(["MailFailedEvent"]);
        expect(wiring.events.failedEvents()[0]).toMatchObject({
            messageId: storedMail.messageId,
            mailer: "primary",
            mailClass: "QueueingReceiptMail",
            recipients: {
                to: [{ address: "ada@example.test", name: "Ada" }],
                cc: [],
                bcc: [{ address: "hidden@example.test", name: null }],
            },
            subject: null,
            reason: "transport",
            errorMessage: failure.message,
        });
        expect(QueueingBuildLog.builds).toEqual([]);
    });

    test.each([
        ["the mail server refused the mail", (): unknown => new MailRejectedError("primary", ["ada@example.test"], 550, true, "no such mailbox"), "rejected"],
        ["the mail server could not be reached", (): unknown => new MailTransportError("primary", "ECONNECTION", "refused"), "transport"],
        ["the mail class's own code threw", (): unknown => new QueueingSubjectFailure(), "error"],
        ["a worker was lost after the mail's one attempt had started", (): unknown => new JobWorkerLostError("DeliverQueuedMailOnceJob", "run-once-started"), "outcome-unknown"],
        ["a worker's lease was lost while it sent the mail", (): unknown => new JobWorkerLostError("DeliverQueuedMailJob", "lease-lost"), "outcome-unknown"],
        ["the mail's last attempt passed its timeout", (): unknown => new JobTimedOutError("DeliverQueuedMailJob", 30_000), "outcome-unknown"],
        ["every worker that took it was lost before it started", (): unknown => new JobWorkerLostError("DeliverQueuedMailOnceJob", "run-once-reclaims-used"), "error"],
        ["something that is not an error was thrown", (): unknown => "a thrown string", "error"],
    ] as const)("when %s, the event's reason is %s (%s)", async (_description, makeFailure, expectedReason) =>
    {
        const { wiring, dispatcher } = await mailOverJobRuntime();

        await dispatcher.reportQueuedMailFailure(storedInlineMail(), makeFailure(), 1, REPORTED_JOB_ID);

        expect(wiring.events.failedEvents().map((event) => [event.reason, event.mailClass, event.subject])).toEqual([
            [expectedReason, null, null],
        ]);
    });

    test("a mail whose stored data cannot be built from is still reported, from the facts that name it, when a newer version wrote the row", async () =>
    {
        const { wiring, dispatcher } = await mailOverJobRuntime();
        const storedMail = { ...storedMailClass("QueueingReceiptMail", { orderId: "A-7" }), version: 2, mail: { kind: "class", className: "QueueingReceiptMail", props: "not an object" } };
        const buildFailure = new QueuedMailPayloadError("version", "is not a form this version of the framework reads.");

        await dispatcher.reportQueuedMailFailure(storedMail, buildFailure, 1, REPORTED_JOB_ID);

        expect(wiring.events.failedEvents().map((event) => [event.messageId, event.mailer, event.mailClass, event.reason, event.errorMessage])).toEqual([
            [storedMail.messageId, "primary", "QueueingReceiptMail", "error", buildFailure.message],
        ]);
        expect(await errorRecordsOnTheMailChannel()).toEqual([]);
    });

    test.each([
        ["no message id", { version: 1 }, "messageId"],
        ["a mail of neither kind", { ...TestQueuedMails.inline(), mail: { kind: "rendered" } }, "mail.kind"],
        ["a recipient that is not an address", { ...TestQueuedMails.inline(), to: [{ address: "not an address", name: null }] }, "to"],
    ] as const)("a row with %s does not say which mail it was: no event is dispatched, nothing is thrown, and the failure is logged once as an error naming the job and the field", async (_description, storedData, unreadableField) =>
    {
        const { wiring, dispatcher } = await mailOverJobRuntime();
        const buildFailure = new QueuedMailPayloadError(unreadableField, "is wrong.");

        await dispatcher.reportQueuedMailFailure(storedData, buildFailure, 1, REPORTED_JOB_ID);

        expect(wiring.events.namesHeard()).toEqual([]);
        expect((await errorRecordsOnTheMailChannel()).map((record) => [record.context["jobId"], record.context["unreadableField"], record.context["error"]])).toEqual([
            [REPORTED_JOB_ID, unreadableField, buildFailure.message],
        ]);
        expect((await errorRecordsOnTheMailChannel())[0]?.message).toContain("cannot be reported as a failed mail");
    });
});

describe("the delivery jobs — run by the job runtime", () =>
{
    test("the job that retries names the mail's exception handler and may run twice, and the job that runs once is the same job declaring runOnce", () =>
    {
        expect(DeliverQueuedMailJob.exceptionHandler).toBe(QueuedMailExceptionHandler);
        expect(DeliverQueuedMailJob.runOnce ?? false).toBe(false);
        expect(DeliverQueuedMailJob.displayName).toBe("DeliverQueuedMailJob");
        expect(DeliverQueuedMailOnceJob.runOnce).toBe(true);
        expect(DeliverQueuedMailOnceJob.exceptionHandler).toBe(QueuedMailExceptionHandler);
        expect(DeliverQueuedMailOnceJob.displayName).toBe("DeliverQueuedMailOnceJob");
        expect(Object.getPrototypeOf(DeliverQueuedMailOnceJob)).toBe(DeliverQueuedMailJob);
    });

    test("an attempt the mail server could not be reached on, with attempts left, is to be retried, and no failure is reported", async () =>
    {
        const { wiring, kernel } = await mailOverJobRuntime();
        const transportFailure = new MailTransportError("primary", "ECONNECTION", "the mail server could not be reached");

        wiring.driver().failNextSendWith(transportFailure);

        const result = await kernel.runAttempt(deliveryAttempt(DELIVERY_JOB_KEY, storedInlineMail(), { attempt: 1, maxAttempts: 3 }));

        expect(result.outcome).toBe("retry");
        expect(JobKernelHarness.errorOf(result, MailTransportError)).toBe(transportFailure);
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("the same failure on the mail's last attempt fails it", async () =>
    {
        const { wiring, kernel } = await mailOverJobRuntime();

        wiring.driver().failNextSendWith(new MailTransportError("primary", "ECONNECTION", "the mail server could not be reached"));

        const result = await kernel.runAttempt(deliveryAttempt(DELIVERY_JOB_KEY, storedInlineMail(), { attempt: 3, maxAttempts: 3 }));

        expect(result.outcome).toBe("failed");
    });

    test("a mail the server refused permanently fails on its first attempt of three, and one it refused temporarily is to be retried", async () =>
    {
        const { wiring, kernel } = await mailOverJobRuntime();
        const storedMail = storedInlineMail({ to: [{ address: "missing@example.test", name: null }], cc: [] });

        wiring.driver().refuseRecipient("missing@example.test");

        const refusedPermanently = await kernel.runAttempt(deliveryAttempt(DELIVERY_JOB_KEY, storedMail, { attempt: 1, maxAttempts: 3 }));

        wiring.driver().refuseRecipient("missing@example.test", { responseCode: 451 });

        const refusedTemporarily = await kernel.runAttempt(deliveryAttempt(DELIVERY_JOB_KEY, storedMail, { attempt: 1, maxAttempts: 3 }));

        expect(refusedPermanently.outcome).toBe("failed");
        expect(JobKernelHarness.errorOf(refusedPermanently, MailRejectedError).isPermanent).toBe(true);
        expect(refusedTemporarily.outcome).toBe("retry");
        expect(JobKernelHarness.errorOf(refusedTemporarily, MailRejectedError).isPermanent).toBe(false);
    });

    test("the failed() hook of a mail that will not be tried again reports it once, from what was queued alone", async () =>
    {
        const { wiring, kernel } = await mailOverJobRuntime();
        const transportFailure = new MailTransportError("primary", "ECONNECTION", "the mail server could not be reached");
        const lastAttempt = deliveryAttempt(DELIVERY_JOB_KEY, storedMailClass("QueueingReceiptMail", { orderId: "A-7" }), { attempt: 3, maxAttempts: 3 });

        await kernel.runFailedHook(lastAttempt, transportFailure);

        expect(wiring.events.failedEvents().map((event) => [event.reason, event.mailClass, event.errorMessage])).toEqual([
            ["transport", "QueueingReceiptMail", transportFailure.message],
        ]);
        // The hook reports from what was queued, and builds no mail.
        expect(QueueingBuildLog.builds).toEqual([]);
    });

    test("the failed() hook of a mail whose row does not say which mail it was logs it once, naming the job, and the hook does not throw", async () =>
    {
        const { wiring, kernel } = await mailOverJobRuntime();
        const lastAttempt = deliveryAttempt(DELIVERY_JOB_KEY, { version: 1 }, { attempt: 3, maxAttempts: 3, jobId: REPORTED_JOB_ID });

        await kernel.runFailedHook(lastAttempt, new QueuedMailPayloadError("messageId", "is not a message id."));

        expect(wiring.events.namesHeard()).toEqual([]);
        expect((await errorRecordsOnTheMailChannel()).map((record) => record.context["jobId"])).toEqual([REPORTED_JOB_ID]);
        expect(logTransport.records().filter((record) => record.message.includes("failed() hook threw"))).toEqual([]);
    });
});

describe("a real queue's sync connection — the mail is sent in the call that queues it", () =>
{
    test("a connection config/queue.ts does not declare is refused where queue() is called, naming the mail and the connections it does declare", async () =>
    {
        const { wiring } = await mailOverSyncQueue();
        const refusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").queue(QueueingReceiptMail, { orderId: "A-1" }, { connection: "reprots" }),
            InvalidMailQueueOptionError
        );

        expect(refusal.option).toBe("connection");
        expect(refusal.message).toStartWith(
            "The mail 'QueueingReceiptMail' cannot be queued: its 'connection' option names a connection config/queue.ts does not declare."
        );
        expect(refusal.message).toContain("Configured connections: sync, reports.");
        expect(Reflect.get(refusal.cause as object, "code")).toBe("queue-unknown-connection");
        expect(wiring.driver().sentMails).toEqual([]);
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("a connection a mail class declares that config/queue.ts does not is refused saying it is the class's", async () =>
    {
        const { wiring } = await mailOverSyncQueue(null, { default: "sync", connections: { sync: { driver: "sync" } } });
        const refusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").queue(QueueingDigestMail, { week: 48 }),
            InvalidMailQueueOptionError
        );

        expect(refusal.message).toContain("its 'connection' option (declared on its class) names a connection config/queue.ts does not declare.");
        expect(wiring.driver().sentMails).toEqual([]);
    });

    test("queue() resolves once the mail has been sent, built in a job scope of its own, and reported as sent", async () =>
    {
        const { wiring } = await mailOverSyncQueue();

        await wiring.manager.to("ada@example.test").queue(QueueingReceiptMail, { orderId: "A-1" });

        expect(wiring.driver().sentMails.map((mail) => mail.subject)).toEqual(["Receipt for order A-1"]);
        expect(QueueingBuildLog.builds).toEqual([{ mailName: "QueueingReceiptMail", scopeChannel: "job", attemptNoteNumber: 1 }]);
        expect(wiring.events.namesHeard()).toEqual(["MailSentEvent"]);
    });

    test("an inline mail is sent the same way, under the message id it was given when it was queued", async () =>
    {
        const { wiring } = await mailOverSyncQueue();

        await wiring.manager.to("ada@example.test").queue({ subject: "Inline, at once", text: "body" });

        expect(wiring.driver().sentMails.map((mail) => mail.subject)).toEqual(["Inline, at once"]);
        expect(wiring.events.sentEvents()[0]?.messageId).toBe(wiring.driver().sentMails[0]?.messageId as string);
    });

    test("a mail class that declares a queue, a connection and a delay of its own still runs at once on a sync connection", async () =>
    {
        const { wiring } = await mailOverSyncQueue();

        await wiring.manager.to("ada@example.test").queue(QueueingDigestMail, { week: 48 });

        expect(wiring.driver().sentMails.map((mail) => mail.subject)).toEqual(["Your digest for week 48"]);
    });

    test("a send that fails is thrown to the code that queued the mail, as the mailer's own error, and reported once as failed", async () =>
    {
        const { wiring } = await mailOverSyncQueue();
        const transportFailure = new MailTransportError("primary", "ECONNECTION", "the mail server could not be reached");

        wiring.driver().failNextSendWith(transportFailure);

        const thrown = await rejectionOf(async () => await wiring.manager.to("ada@example.test").queue(QueueingReceiptMail, { orderId: "A-1" }));

        expect(thrown).toBe(transportFailure);
        expect(wiring.driver().sentMails).toEqual([]);
        expect(wiring.events.failedEvents().map((event) => [event.reason, event.mailClass, event.subject])).toEqual([
            ["transport", "QueueingReceiptMail", null],
        ]);
    });

    test("a mail asking for three attempts gets one on a sync connection, since the caller is waiting: its first failure is thrown and reported", async () =>
    {
        const { wiring } = await mailOverSyncQueue();
        const transportFailure = new MailTransportError("primary", "ECONNECTION", "the mail server could not be reached");

        wiring.driver().failNextSendWith(transportFailure);

        const thrown = await rejectionOf(
            async () => await wiring.manager.to("ada@example.test").queue({ subject: "Three asked for", text: "body" }, { maxAttempts: 3 })
        );

        expect(thrown).toBe(transportFailure);
        expect(wiring.driver().sentMails).toEqual([]);
        expect(wiring.events.namesHeard()).toEqual(["MailFailedEvent"]);
    });

    test("a mistake in the mail class's own code is thrown from queue() on a sync connection, and reported as failed with the reason error", async () =>
    {
        const { wiring } = await mailOverSyncQueue();

        await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").queue(QueueingBrokenSubjectMail, { orderId: "A-1" }),
            QueueingSubjectFailure
        );

        expect(wiring.events.failedEvents().map((event) => [event.reason, event.mailClass])).toEqual([["error", "QueueingBrokenSubjectMail"]]);
    });
});

describe("a real queue's sync connection — inside a database transaction", () =>
{
    test("a mail queued inside a transaction is not sent until the COMMIT, and is sent then", async () =>
    {
        const database = newFakeDatabase();
        const { wiring } = await mailOverSyncQueue(database);
        const sentCountsBeforeTheCommit: number[] = [];

        await database.manager.connection().transaction(async () =>
        {
            await wiring.manager.to("ada@example.test").queue(QueueingReceiptMail, { orderId: "A-1" });
            sentCountsBeforeTheCommit.push(wiring.driver().sentMails.length);
        });

        expect(sentCountsBeforeTheCommit).toEqual([0]);
        expect(wiring.driver().sentMails.map((mail) => mail.subject)).toEqual(["Receipt for order A-1"]);
        expect(wiring.events.namesHeard()).toEqual(["MailSentEvent"]);
    });

    test("a rollback drops the mail: it is never sent, and nothing is reported", async () =>
    {
        const database = newFakeDatabase();
        const { wiring } = await mailOverSyncQueue(database);

        await FailureCapture.rejection(
            async () => await database.manager.connection().transaction(async () =>
            {
                await wiring.manager.to("ada@example.test").queue(QueueingReceiptMail, { orderId: "A-1" });

                throw new RollbackRequested();
            }),
            RollbackRequested
        );

        expect(wiring.driver().sentMails).toEqual([]);
        expect(wiring.events.namesHeard()).toEqual([]);
        expect(QueueingBuildLog.builds).toEqual([]);
    });

    test("a mail that fails at the COMMIT is reported as failed and not thrown: queue() had already resolved, and the transaction's work stands", async () =>
    {
        const database = newFakeDatabase();
        const { wiring } = await mailOverSyncQueue(database);
        const transportFailure = new MailTransportError("primary", "ECONNECTION", "the mail server could not be reached");

        wiring.driver().failNextSendWith(transportFailure);

        const transactionResult = await database.manager.connection().transaction(async () =>
        {
            await wiring.manager.to("ada@example.test").queue(QueueingReceiptMail, { orderId: "A-1" });

            return "the transaction's own result";
        });

        expect(transactionResult).toBe("the transaction's own result");
        expect(wiring.driver().sentMails).toEqual([]);
        expect(wiring.events.failedEvents().map((event) => [event.reason, event.errorMessage])).toEqual([
            ["transport", transportFailure.message],
        ]);
    });

    test("a mail queued outside any transaction, in an app with a database, is sent at once, and the sync connection sends the database no statement", async () =>
    {
        const database = newFakeDatabase();
        const { wiring } = await mailOverSyncQueue(database);

        await wiring.manager.to("ada@example.test").queue({ subject: "No transaction", text: "body" });

        expect(wiring.driver().sentMails).toHaveLength(1);
        expect(database.statements()).toEqual([]);
    });
});
