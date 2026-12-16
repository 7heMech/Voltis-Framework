import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { StarterConfigFile } from "#voltis/modules/Config/StarterConfigFile";
import { TestTableInspections } from "#voltis/modules/Testing/Internal/Database/TestTableInspections";

import { ExceptionHandlerIndex } from "#voltis/modules/ExceptionHandling/ExceptionHandlerIndex";
import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";
import type { QueuedWorkKind } from "#voltis/modules/Job/Types/QueuedWorkKind";
import { InvalidJobRowError } from "#voltis/modules/Queue/Errors/InvalidJobRowError";
import { LeaseKeeperMisuseError } from "#voltis/modules/Queue/Errors/LeaseKeeperMisuseError";
import { LeaseRenewalUnconfirmedError } from "#voltis/modules/Queue/Errors/LeaseRenewalUnconfirmedError";
import { LeaseThreadBootRefusedError } from "#voltis/modules/Queue/Errors/LeaseThreadBootRefusedError";
import { LeaseThreadStartError } from "#voltis/modules/Queue/Errors/LeaseThreadStartError";
import { QueueClosedError } from "#voltis/modules/Queue/Errors/QueueClosedError";
import { QueueConfigInvalidError } from "#voltis/modules/Queue/Errors/QueueConfigInvalidError";
import { QueueConfigMissingError } from "#voltis/modules/Queue/Errors/QueueConfigMissingError";
import { QueueDriverNotWorkableError } from "#voltis/modules/Queue/Errors/QueueDriverNotWorkableError";
import { QueueError } from "#voltis/modules/Queue/Errors/QueueError";
import { QueueInstanceFileError } from "#voltis/modules/Queue/Errors/QueueInstanceFileError";
import { QueueOptionInvalidError } from "#voltis/modules/Queue/Errors/QueueOptionInvalidError";
import { QueuePushInManualTransactionError } from "#voltis/modules/Queue/Errors/QueuePushInManualTransactionError";
import { QueueStoreUnreachableError } from "#voltis/modules/Queue/Errors/QueueStoreUnreachableError";
import { QueueTableMismatchError } from "#voltis/modules/Queue/Errors/QueueTableMismatchError";
import { QueueTablesMissingError } from "#voltis/modules/Queue/Errors/QueueTablesMissingError";
import { QueueWiringError } from "#voltis/modules/Queue/Errors/QueueWiringError";
import { ScheduleDefinitionError } from "#voltis/modules/Queue/Errors/ScheduleDefinitionError";
import { SyncJobDepthExceededError } from "#voltis/modules/Queue/Errors/SyncJobDepthExceededError";
import { UnknownQueueConnectionError } from "#voltis/modules/Queue/Errors/UnknownQueueConnectionError";
import type { ScheduleDefinitionReason } from "#voltis/modules/Queue/Scheduling/Types/ScheduleDefinitionReason";
import type { LeaseKeeperMisuse, LeaseKeeperMisuseReason } from "#voltis/modules/Queue/Types/LeaseKeeperMisuse";
import type { QueueWiringReason } from "#voltis/modules/Queue/Types/QueueWiringReason";

/**
 * The Queue module's errors, as one family: each concrete class carries
 * the minification-safe name pair, a stable `queue-` code and a `{ cause }`
 * option, and one mapping on `QueueError` catches every one of them. A
 * row per class; the completeness check fails when a class lands in
 * Errors/ without one. Every message is pinned whole, for every reason
 * and every kind of work a class words differently, so a change to one
 * is a deliberate change to what an operator reads.
 */

type ErrorCatalogueEntry = {
    readonly className: string;
    readonly errorClass: { readonly displayName: string };
    readonly expectedCode: string;
    readonly construct: (options?: { cause?: unknown }) => QueueError;
};

const JOB_ID = "01970000-0000-7000-8000-00000000002a";

const UNUSABLE_JOBS_TABLE = TestTableInspections.mismatched("jobs", ["reserved_by", "lease_expires_at"]);

const ERROR_CATALOGUE: readonly ErrorCatalogueEntry[] = [
    {
        className: "InvalidJobRowError",
        errorClass: InvalidJobRowError,
        expectedCode: "queue-invalid-job-row",
        construct: (options) => new InvalidJobRowError("database", JOB_ID, "Its attempts column is negative.", options),
    },
    {
        className: "LeaseKeeperMisuseError",
        errorClass: LeaseKeeperMisuseError,
        expectedCode: "queue-lease-keeper-misuse",
        construct: (options) => new LeaseKeeperMisuseError({ reason: "thread-started-twice" }, options),
    },
    {
        className: "LeaseRenewalUnconfirmedError",
        errorClass: LeaseRenewalUnconfirmedError,
        expectedCode: "queue-lease-renewal-unconfirmed",
        construct: (options) => new LeaseRenewalUnconfirmedError(JOB_ID, options),
    },
    {
        className: "LeaseThreadBootRefusedError",
        errorClass: LeaseThreadBootRefusedError,
        expectedCode: "queue-lease-thread-boot-refused",
        construct: (options) => new LeaseThreadBootRefusedError(options),
    },
    {
        className: "LeaseThreadStartError",
        errorClass: LeaseThreadStartError,
        expectedCode: "queue-lease-thread-start-failed",
        construct: (options) => new LeaseThreadStartError("database", "the thread did not report that it was ready.", options),
    },
    {
        className: "QueueClosedError",
        errorClass: QueueClosedError,
        expectedCode: "queue-closed",
        construct: (options) => new QueueClosedError("SendReceiptJob", "job", options),
    },
    {
        className: "QueueConfigInvalidError",
        errorClass: QueueConfigInvalidError,
        expectedCode: "queue-config-invalid",
        construct: (options) => new QueueConfigInvalidError("queue.default", "must name a configured connection.", options),
    },
    {
        className: "QueueConfigMissingError",
        errorClass: QueueConfigMissingError,
        expectedCode: "queue-config-missing",
        construct: (options) => new QueueConfigMissingError("queue.default", options),
    },
    {
        className: "QueueDriverNotWorkableError",
        errorClass: QueueDriverNotWorkableError,
        expectedCode: "queue-driver-not-workable",
        construct: (options) => new QueueDriverNotWorkableError("sync", ["database"], options),
    },
    {
        className: "QueueInstanceFileError",
        errorClass: QueueInstanceFileError,
        expectedCode: "queue-instance-file-unusable",
        construct: (options) => new QueueInstanceFileError(
            "status-file",
            "/srv/app/storage/framework/queue.status.json",
            { problem: "not-a-file", found: "a directory" },
            options
        ),
    },
    {
        className: "QueueOptionInvalidError",
        errorClass: QueueOptionInvalidError,
        expectedCode: "queue-option-invalid",
        construct: (options) => new QueueOptionInvalidError("SendReceiptJob", "job", "delay", "is negative.", options),
    },
    {
        className: "QueueStoreUnreachableError",
        errorClass: QueueStoreUnreachableError,
        expectedCode: "queue-store-unreachable",
        construct: (options) => new QueueStoreUnreachableError("database", "primary", "connect ECONNREFUSED 127.0.0.1:5432.", options),
    },
    {
        className: "QueuePushInManualTransactionError",
        errorClass: QueuePushInManualTransactionError,
        expectedCode: "queue-push-in-manual-transaction",
        construct: (options) => new QueuePushInManualTransactionError("SendReceiptJob", "job", options),
    },
    {
        className: "QueueTableMismatchError",
        errorClass: QueueTableMismatchError,
        expectedCode: "queue-table-mismatch",
        construct: (options) => new QueueTableMismatchError("database", "jobs", UNUSABLE_JOBS_TABLE, options),
    },
    {
        className: "QueueTablesMissingError",
        errorClass: QueueTablesMissingError,
        expectedCode: "queue-tables-missing",
        construct: (options) => new QueueTablesMissingError("database", ["jobs", "failed_jobs"], options),
    },
    {
        className: "QueueWiringError",
        errorClass: QueueWiringError,
        expectedCode: "queue-wiring",
        construct: (options) => new QueueWiringError("job-kernel-not-connected", options),
    },
    {
        className: "ScheduleDefinitionError",
        errorClass: ScheduleDefinitionError,
        expectedCode: "queue-schedule-definition",
        construct: (options) => new ScheduleDefinitionError("no-frequency", "modules/Reports/ReportsModule.ts", "it has no frequency.", options),
    },
    {
        className: "SyncJobDepthExceededError",
        errorClass: SyncJobDepthExceededError,
        expectedCode: "queue-sync-job-depth-exceeded",
        construct: (options) => new SyncJobDepthExceededError(100, ["OrderPlacedJob", "SendReceiptJob"], options),
    },
    {
        className: "UnknownQueueConnectionError",
        errorClass: UnknownQueueConnectionError,
        expectedCode: "queue-unknown-connection",
        construct: (options) => new UnknownQueueConnectionError("redis", ["sync", "database"], options),
    },
];

const catalogueRows = ERROR_CATALOGUE.map((entry) => [entry.className, entry] as const);

const REPORT_REQUEST =
    "This is a bug in Voltis itself, not in your application, so there is nothing to change in your code. " +
    "Please report it to the Voltis maintainers, with this message.";

const MISUSE_MESSAGES: readonly (readonly [string, LeaseKeeperMisuse, string])[] = [
    [
        "thread-started-twice",
        { reason: "thread-started-twice" },
        "The queue worker asked its lease keeper to start the lease thread a second time. A worker has one lease " +
        "thread for its whole life, which renews the running job's lease, and this worker's has already been " +
        "started, so a second thread was not started.",
    ],
    [
        "thread-start-after-failure",
        { reason: "thread-start-after-failure", startFailure: "it exited with code 1 before it was ready." },
        "The queue worker asked its lease keeper to start the lease thread again, after its first start had failed: " +
        "it exited with code 1 before it was ready. A worker whose lease thread cannot start takes no job and stops, " +
        "so the thread was not started again.",
    ],
    [
        "thread-start-after-close",
        { reason: "thread-start-after-close" },
        "The queue worker asked its lease keeper to start the lease thread after the keeper had been closed, with no " +
        "thread started before it. A worker closes its lease keeper only as it stops, so no thread was started.",
    ],
    [
        "second-lease",
        { reason: "second-lease", keptJobId: "job-1", requestedJobName: "SendReceiptJob", requestedJobId: "job-2" },
        "The queue worker asked its lease keeper to keep the lease on job 'SendReceiptJob' (job-2) while it was " +
        "still keeping the lease on job 'job-1'. A worker runs one job at a time, so it keeps one lease at a time: " +
        "keeping both would leave the first job's lease being renewed after that job had settled. The second job " +
        "was not run, and its lease will lapse, so another worker can take it.",
    ],
    [
        "thread-not-running, before the thread was started",
        { reason: "thread-not-running", threadState: "not-started", request: "keep-lease", requestedJobName: "SendReceiptJob", requestedJobId: "job-2" },
        "The queue worker asked its lease keeper to keep the lease on job 'SendReceiptJob' (job-2), but the lease " +
        "thread had not been started yet. Only that thread can keep a lease while a job blocks the worker's main " +
        "thread, so the job was not run, and its lease will lapse, so another worker can take it.",
    ],
    [
        "thread-not-running, after the thread was closed",
        { reason: "thread-not-running", threadState: "closed", request: "keep-lease", requestedJobName: "SendReceiptJob", requestedJobId: "job-2" },
        "The queue worker asked its lease keeper to keep the lease on job 'SendReceiptJob' (job-2), but the lease " +
        "thread had already been closed, because the worker is stopping. Only that thread can keep a lease while a " +
        "job blocks the worker's main thread, so the job was not run, and its lease will lapse, so another worker " +
        "can take it.",
    ],
    [
        "thread-not-running, while the thread was starting",
        { reason: "thread-not-running", threadState: "starting", request: "keep-lease", requestedJobName: "SendReceiptJob", requestedJobId: "job-2" },
        "The queue worker asked its lease keeper to keep the lease on job 'SendReceiptJob' (job-2), but the lease " +
        "thread was still starting, and had not yet reported that it was ready. Only that thread can keep a lease " +
        "while a job blocks the worker's main thread, so the job was not run, and its lease will lapse, so another " +
        "worker can take it.",
    ],
    [
        "thread-not-running, after the thread failed to start",
        { reason: "thread-not-running", threadState: "start-failed", request: "keep-lease", requestedJobName: "SendReceiptJob", requestedJobId: "job-2" },
        "The queue worker asked its lease keeper to keep the lease on job 'SendReceiptJob' (job-2), but the lease " +
        "thread had failed to start. Only that thread can keep a lease while a job blocks the worker's main thread, " +
        "so the job was not run, and its lease will lapse, so another worker can take it.",
    ],
    [
        "thread-not-running, a deadline asked for before the thread was started",
        { reason: "thread-not-running", threadState: "not-started", request: "enforce-deadline", requestedJobName: "LeftoverJob", requestedJobId: "job-3" },
        "The queue worker asked its lease keeper to enforce a deadline while it waits for code from job 'LeftoverJob' " +
        "(job-3) that kept running after its attempt ended, but the lease thread had not been started yet. Only that " +
        "thread can enforce a deadline while the worker's main thread is blocked, so the wait was not started.",
    ],
    [
        "thread-not-running, a deadline asked for after the thread was closed",
        { reason: "thread-not-running", threadState: "closed", request: "enforce-deadline", requestedJobName: "LeftoverJob", requestedJobId: "job-3" },
        "The queue worker asked its lease keeper to enforce a deadline while it waits for code from job 'LeftoverJob' " +
        "(job-3) that kept running after its attempt ended, but the lease thread had already been closed, because the " +
        "worker is stopping. Only that thread can enforce a deadline while the worker's main thread is blocked, so the " +
        "wait was not started.",
    ],
    [
        "deadline-while-lease-kept",
        { reason: "deadline-while-lease-kept", keptJobId: "job-1", requestedJobName: "SendReceiptJob", requestedJobId: "job-2" },
        "The queue worker asked its lease thread to enforce a deadline while it waits for code from job " +
        "'SendReceiptJob' (job-2) that kept running after its attempt ended, but the thread is still keeping the " +
        "lease on job 'job-1'. That deadline is only for the wait after a job has settled and its lease has been " +
        "let go: while a lease is kept, its deadline is set through the lease, and a second one beside it would " +
        "leave the thread enforcing two deadlines at once. The wait was not started.",
    ],
];

const WIRING_MESSAGES: readonly (readonly [QueueWiringReason, string])[] = [
    [
        "job-kernel-not-connected",
        "A job was queued on a sync connection before the job runtime was connected. The Queue module connects it " +
        "when the framework modules boot, which is before any userland module's register() hook runs, so only code " +
        "that runs earlier, such as a userland module's config() hook, can queue a job too soon. Queue it from a " +
        "register() hook, a boot() hook or later.",
    ],
    [
        "job-kernel-already-connected",
        "The queue was connected to the job runtime twice. The Queue module connects it once per boot.",
    ],
    [
        "framework-jobs-already-connected",
        "The queue was asked twice for the handle that queues and schedules the framework's own jobs. The Queue " +
        "module takes it once per boot, so nothing an application runs can queue one of them.",
    ],
    [
        "schedule-registration-already-opened",
        "The queue's schedule registration was opened twice. The application's kernel opens it once per boot, to " +
        "run every module's schedule() hook; schedules are declared there and nowhere else.",
    ],
    [
        "schedule-registration-not-closed",
        "The queue's schedule was read before every module had declared its entries. It is fixed once the " +
        "application's kernel has run every module's schedule() hook, so it can be read from a userland module's " +
        "boot() hook onwards.",
    ],
];

/** Every schedule refusal reason, listed through a record over the union so a new one does not compile until it is here. */
const EVERY_SCHEDULE_REASON: Record<ScheduleDefinitionReason, true> = {
    "unqueueable-job": true,
    "no-frequency": true,
    "second-frequency": true,
    "invalid-time": true,
    "invalid-expression": true,
    "invalid-timezone": true,
    "second-timezone": true,
    "no-future-run": true,
    "duplicate-entry": true,
    "async-schedule-hook": true,
    "registration-closed": true,
    "no-queue": true,
};

const EVERY_KIND: Record<QueuedWorkKind, true> = { job: true, listener: true, framework: true };

/** How each class that names a kind of work words it, for every kind. */
const KIND_WORDING: readonly (readonly [string, QueuedWorkKind, () => QueueError, string])[] = [
    [
        "QueueClosedError",
        "job",
        () => new QueueClosedError("SendReceiptJob", "job"),
        "Job 'SendReceiptJob' cannot be queued: the application has shut down its queue. Await the work that queues " +
        "jobs and dispatches events before the application shuts down, or queue them from a module's shutdown() hook.",
    ],
    [
        "QueueClosedError",
        "framework",
        () => new QueueClosedError("PruneFinishedJobsJob", "framework"),
        "Job 'PruneFinishedJobsJob' cannot be queued: the application has shut down its queue. Await the work that " +
        "queues jobs and dispatches events before the application shuts down, or queue them from a module's " +
        "shutdown() hook.",
    ],
    [
        "QueueClosedError",
        "listener",
        () => new QueueClosedError("SendWelcomeEmail", "listener"),
        "A delivery to the queued listener 'SendWelcomeEmail' cannot be queued: the application has shut down its " +
        "queue. Await the work that queues jobs and dispatches events before the application shuts down, or queue " +
        "them from a module's shutdown() hook.",
    ],
    [
        "QueuePushInManualTransactionError",
        "job",
        () => new QueuePushInManualTransactionError("SendReceiptJob", "job"),
        "Job 'SendReceiptJob' cannot be queued while a beginTransaction() handle is open in the request: nothing can " +
        "tell whether it should stand or fall with it. Settle the handle first, or use db().transaction(...), whose " +
        "queued work stands or falls with it.",
    ],
    [
        "QueuePushInManualTransactionError",
        "framework",
        () => new QueuePushInManualTransactionError("PruneFinishedJobsJob", "framework"),
        "Job 'PruneFinishedJobsJob' cannot be queued while a beginTransaction() handle is open in the request: " +
        "nothing can tell whether it should stand or fall with it. Settle the handle first, or use " +
        "db().transaction(...), whose queued work stands or falls with it.",
    ],
    [
        "QueuePushInManualTransactionError",
        "listener",
        () => new QueuePushInManualTransactionError("SendWelcomeEmail", "listener"),
        "A delivery to the queued listener 'SendWelcomeEmail' cannot be queued while a beginTransaction() handle is " +
        "open in the request: nothing can tell whether it should stand or fall with it. Settle the handle first, or " +
        "use db().transaction(...), whose queued work stands or falls with it.",
    ],
    [
        "QueueOptionInvalidError",
        "job",
        () => new QueueOptionInvalidError("SendReceiptJob", "job", "delay", "is negative."),
        "Job 'SendReceiptJob' cannot be queued: its 'delay' option is negative.",
    ],
    [
        "QueueOptionInvalidError",
        "framework",
        () => new QueueOptionInvalidError("PruneFinishedJobsJob", "framework", "queue", "cannot be set."),
        "Job 'PruneFinishedJobsJob' cannot be queued: its 'queue' option cannot be set.",
    ],
    [
        "QueueOptionInvalidError",
        "listener",
        () => new QueueOptionInvalidError("SendWelcomeEmail", "listener", "delay", "is negative."),
        "Listener 'SendWelcomeEmail' cannot run on the queue: its 'delay' option is negative.",
    ],
];

describe("Queue module errors", () =>
{
    describe("the family base — QueueError", () =>
    {
        test.each(catalogueRows)("%s is a QueueError and a real Error", (_, entry) =>
        {
            const error = entry.construct();

            expect(error).toBeInstanceOf(QueueError);
            expect(error).toBeInstanceOf(Error);
        });

        test("the base carries the minification-safe displayName", () =>
        {
            expect(QueueError.displayName).toBe("QueueError");
        });

        test("one mapping on QueueError catches every error in the family, through prototype-chain dispatch", () =>
        {
            // The base's docblock promises `{ exceptions: [QueueError],
            // handler }` catches the whole family; the index every
            // channel's resolver uses is what keeps that promise.
            class FamilyHandler {}

            const index = new ExceptionHandlerIndex([{ exceptions: [QueueError], handler: FamilyHandler }]);

            for (const entry of ERROR_CATALOGUE)
            {
                expect(index.findHandlerFor(entry.construct())).toBe(FamilyHandler);
            }
        });
    });

    describe("the displayName and name pair", () =>
    {
        // A log record is labelled by `name`, and `displayName` survives
        // an identifier-mangling build: both must match the class name.
        test.each(catalogueRows)("%s carries the pair, and readConstructorName reads its displayName", (_, entry) =>
        {
            expect(entry.errorClass.displayName).toBe(entry.className);
            expect(readConstructorName(entry.errorClass)).toBe(entry.className);
            expect(entry.construct().name).toBe(entry.className);
        });
    });

    describe("machine-readable codes", () =>
    {
        test.each(catalogueRows)("%s advertises its exact code, under the queue- prefix", (_, entry) =>
        {
            const code = entry.construct().code;

            expect(code).toBe(entry.expectedCode);
            expect(code.startsWith("queue-")).toBe(true);
        });

        test("codes are unique across the family, so a log query or an alert rule can match on one alone", () =>
        {
            const codes = ERROR_CATALOGUE.map((entry) => entry.construct().code);

            expect(new Set(codes).size).toBe(codes.length);
        });

        test("each class declares its code as a literal, so a switch over codes narrows at compile time", () =>
        {
            // The annotations are the pin, held by `bun run typecheck`:
            // widening a declaration back to `string` makes them illegal.
            const optionCode: "queue-option-invalid" = new QueueOptionInvalidError("SendReceiptJob", "job", "delay", "is negative.").code;
            const closedCode: "queue-closed" = new QueueClosedError("SendReceiptJob", "job").code;
            const wiringCode: "queue-wiring" = new QueueWiringError("job-kernel-already-connected").code;
            const rowCode: "queue-invalid-job-row" = new InvalidJobRowError("database", JOB_ID, "Its queue is empty.").code;
            const misuseCode: "queue-lease-keeper-misuse" = new LeaseKeeperMisuseError({ reason: "thread-started-twice" }).code;

            expect([optionCode, closedCode, wiringCode, rowCode, misuseCode]).toEqual([
                "queue-option-invalid",
                "queue-closed",
                "queue-wiring",
                "queue-invalid-job-row",
                "queue-lease-keeper-misuse",
            ]);
        });
    });

    describe("cause chaining", () =>
    {
        test.each(catalogueRows)("%s keeps the failure it wraps as its cause", (_, entry) =>
        {
            const cause = new Error("the failure underneath");

            expect(entry.construct({ cause: cause }).cause).toBe(cause);
        });

        test.each(catalogueRows)("%s built without a cause has none, rather than an empty one", (_, entry) =>
        {
            expect(entry.construct().cause).toBeUndefined();
            expect(Object.hasOwn(entry.construct(), "cause")).toBe(false);
            expect(Object.hasOwn(entry.construct({}), "cause")).toBe(false);
        });

        test.each(catalogueRows)("%s keeps a cause that is not an Error, such as a thrown string", (_, entry) =>
        {
            expect(entry.construct({ cause: "a thrown string" }).cause).toBe("a thrown string");
        });
    });

    describe("catalogue completeness", () =>
    {
        test("the table covers every concrete error class in the Errors/ directory, and nothing else, read from the real source tree", () =>
        {
            // A literal count could only watch the table's own length; the
            // scan makes the table and the directory the same set, so a
            // new error class without a row fails here, naming the class.
            const errorsDirectoryPath = fileURLToPath(new URL("../../../Errors", import.meta.url));

            const classNamesInDirectory = readdirSync(errorsDirectoryPath)
                .filter((fileName) => fileName.endsWith(".ts"))
                .map((fileName) => fileName.slice(0, -".ts".length))
                .filter((className) => className !== "QueueError")
                .toSorted();

            const classNamesInCatalogue = ERROR_CATALOGUE.map((entry) => entry.className).toSorted();

            expect(classNamesInCatalogue).toEqual(classNamesInDirectory);
            expect(classNamesInCatalogue.length).toBe(19);
        });

        test("the base is abstract, so every error the queue throws is one of the classes above", () =>
        {
            expect(QueueError.prototype).toBeInstanceOf(Error);
            expect(ERROR_CATALOGUE.every((entry) => Object.getPrototypeOf(entry.errorClass) === QueueError)).toBe(true);
        });
    });

    describe("LeaseKeeperMisuseError — the framework's own worker, never the application", () =>
    {
        test.each(MISUSE_MESSAGES)("for %s, the message says what was asked and what was left undone, then asks for a bug report", (_, misuse, description) =>
        {
            const error = new LeaseKeeperMisuseError(misuse);

            expect(error.message).toBe(`${description} ${REPORT_REQUEST}`);
            expect(error.reason).toBe(misuse.reason);
        });

        test("the message table covers every reason, so a new reason cannot ship without its wording pinned", () =>
        {
            const everyReason: Record<LeaseKeeperMisuseReason, true> = {
                "thread-started-twice": true,
                "thread-start-after-failure": true,
                "thread-start-after-close": true,
                "second-lease": true,
                "thread-not-running": true,
                "deadline-while-lease-kept": true,
            };

            const reasonsInTable: readonly string[] = [...new Set(MISUSE_MESSAGES.map(([, misuse]) => misuse.reason))].toSorted();

            expect(reasonsInTable).toEqual(Object.keys(everyReason).toSorted());
        });
    });

    describe("QueueWiringError — the queue's own wiring", () =>
    {
        test.each(WIRING_MESSAGES)("for %s, the message says what went wrong and when it is allowed", (reason, message) =>
        {
            const error = new QueueWiringError(reason);

            expect(error.message).toBe(message);
            expect(error.reason).toBe(reason);
        });

        test("the message table covers every reason", () =>
        {
            const everyReason: Record<QueueWiringReason, true> = {
                "job-kernel-not-connected": true,
                "job-kernel-already-connected": true,
                "framework-jobs-already-connected": true,
                "schedule-registration-already-opened": true,
                "schedule-registration-not-closed": true,
            };

            const reasonsInTable: readonly string[] = WIRING_MESSAGES.map(([reason]) => reason).toSorted();

            expect(reasonsInTable).toEqual(Object.keys(everyReason).toSorted());
        });
    });

    describe("ScheduleDefinitionError — what declared the entry, and the detail", () =>
    {
        test.each(Object.keys(EVERY_SCHEDULE_REASON) as ScheduleDefinitionReason[])(
            "for %s, the message names what declared the schedule and gives the detail, and the reason rides its field",
            (reason) =>
            {
                const error = new ScheduleDefinitionError(reason, "modules/Reports/ReportsModule.ts", "the entry for SendDigestJob is wrong.");

                expect(error.message).toBe(
                    "modules/Reports/ReportsModule.ts declared a schedule the queue refuses: the entry for SendDigestJob is wrong."
                );
                expect(error.reason).toBe(reason);
                expect(error.declaredBy).toBe("modules/Reports/ReportsModule.ts");
            }
        );

        test("the framework's own entries name it as what declared them", () =>
        {
            expect(new ScheduleDefinitionError("unqueueable-job", "The Queue framework module", "its job cannot be queued.").message)
                .toBe("The Queue framework module declared a schedule the queue refuses: its job cannot be queued.");
        });
    });

    describe("the classes that word each kind of queued work", () =>
    {
        test.each(KIND_WORDING)("%s for a %s", (_, kind, construct, message) =>
        {
            const error = construct();

            expect(error.message).toBe(message);
            expect(Reflect.get(error, "kind")).toBe(kind);
        });

        test("each class that words a kind of work has a row for every kind", () =>
        {
            const everyKind = Object.keys(EVERY_KIND).toSorted();

            for (const className of ["QueueClosedError", "QueuePushInManualTransactionError", "QueueOptionInvalidError"])
            {
                const kindsInTable: readonly string[] = KIND_WORDING.filter(([rowClassName]) => rowClassName === className).map(([, kind]) => kind).toSorted();

                expect(kindsInTable).toEqual(everyKind);
            }
        });

        test("each carries the class name it refused, and the option error the option too", () =>
        {
            const optionError = new QueueOptionInvalidError("SendReceiptJob", "job", "maxAttempts", "is zero.");

            expect([optionError.className, optionError.option]).toEqual(["SendReceiptJob", "maxAttempts"]);
            expect(new QueueClosedError("SendReceiptJob", "job").className).toBe("SendReceiptJob");
            expect(new QueuePushInManualTransactionError("SendReceiptJob", "job").className).toBe("SendReceiptJob");
        });
    });

    describe("the config errors — the key, and what to do", () =>
    {
        test("QueueConfigInvalidError names the key and the problem, and says where to fix it", () =>
        {
            const error = new QueueConfigInvalidError("queue.worker.lease", "must be a Duration.");

            expect(error.message).toBe("Queue config value 'queue.worker.lease' is invalid: must be a Duration. Fix it in your app's 'config/queue.ts' and reboot.");
            expect(error.configKeyPath).toBe("queue.worker.lease");
        });

        test("QueueConfigMissingError names the key, and where a complete config/queue.ts is", () =>
        {
            const error = new QueueConfigMissingError("queue.connections");

            expect(error.message).toBe(
                "Required Queue config key 'queue.connections' is not set. The Queue module needs a 'config/queue.ts' " +
                "file in your app, exporting at least the default connection and the connection map. " +
                StarterConfigFile.whereToFind("queue.ts")
            );
            expect(error.missingKey).toBe("queue.connections");
        });

        test("UnknownQueueConnectionError lists the configured names, so a typo is visible where it fails", () =>
        {
            const error = new UnknownQueueConnectionError("databse", ["sync", "database"]);

            expect(error.message).toBe("No queue connection named 'databse' is configured. Configured connections: sync, database.");
            expect(error.connectionName).toBe("databse");
            expect(error.configuredConnectionNames).toEqual(["sync", "database"]);
        });

        // Regression: the name was written into the message raw, and the
        // console renders an error keeping its line breaks, so a name typed
        // with a line break started a new line in the operator's terminal,
        // and an invisible character in a mistyped name was not shown.
        test("regression: UnknownQueueConnectionError writes every character a queue name cannot hold as an escape, a line break included, and keeps the name as given", () =>
        {
            const connectionName = "data\nbase\u200B \x1B[2J\uD800";
            const error = new UnknownQueueConnectionError(connectionName, ["sync", "database"]);

            expect(error.message).toBe(
                "No queue connection named 'data\\u{000A}base\\u{200B}\\u{0020}\\u{001B}[2J\\u{D800}' is configured. " +
                "Configured connections: sync, database."
            );
            expect(error.message).not.toMatch(/[\x00-\x1F\x7F-\x9F\p{Cf}]/u);
            expect(error.message.isWellFormed()).toBe(true);
            expect(error.connectionName).toBe(connectionName);
        });

        test("UnknownQueueConnectionError keeps an emoji or an accented letter in a name as it is, since a terminal shows each as itself", () =>
        {
            const error = new UnknownQueueConnectionError("caf\u00E9\u{1F4E8}", ["sync"]);

            expect(error.message).toBe("No queue connection named 'caf\u00E9\u{1F4E8}' is configured. Configured connections: sync.");
        });

        test("QueueDriverNotWorkableError names the connections that do have workers, or says none is configured", () =>
        {
            const withWorkable = new QueueDriverNotWorkableError("sync", ["database", "archive"]);
            const withNone = new QueueDriverNotWorkableError("sync", []);

            expect(withWorkable.message).toBe(
                "Queue connection 'sync' runs its jobs inside the process that queues them, so it has no worker, tables " +
                "or job history. Use one of: database, archive, by setting QUEUE_CONNECTION or passing --connection."
            );
            expect(withNone.message).toBe(
                "Queue connection 'sync' runs its jobs inside the process that queues them, so it has no worker, tables " +
                "or job history. None is configured in config/queue.ts."
            );
            expect([withWorkable.connectionName, withWorkable.workableConnections]).toEqual(["sync", ["database", "archive"]]);
        });
    });

    describe("QueueInstanceFileError — the supervisor's lock and status file, and what to do about them", () =>
    {
        const LOCK_PATH = "/srv/app/storage/framework/queue.pid";
        const STATUS_PATH = "/srv/app/storage/framework/queue.status.json";

        test("something other than a file at the path names the file, the path, what is there, and that it is to be removed", () =>
        {
            const error = new QueueInstanceFileError("status-file", STATUS_PATH, { problem: "not-a-file", found: "a directory" });

            expect(error.message).toBe(
                `The queue supervisor's status file cannot be used: '${STATUS_PATH}' holds a directory where the status ` +
                "file should be, so queue:status, queue:stop, queue:restart and queue:start cannot read it, and a queue " +
                `supervisor cannot write it. Remove what is at '${STATUS_PATH}', then run the command again: a queue ` +
                "supervisor writes its status file itself when it starts."
            );
            expect([error.file, error.path, error.problem]).toEqual(["status-file", STATUS_PATH, { problem: "not-a-file", found: "a directory" }]);
        });

        test("the lock is named as the lock, with the same advice", () =>
        {
            const error = new QueueInstanceFileError("lock", LOCK_PATH, { problem: "not-a-file", found: "a named pipe" });

            expect(error.message).toBe(
                `The queue supervisor's lock cannot be used: '${LOCK_PATH}' holds a named pipe where the lock should be, ` +
                "so queue:status, queue:stop, queue:restart and queue:start cannot read it, and a queue supervisor cannot " +
                `write it. Remove what is at '${LOCK_PATH}', then run the command again: a queue supervisor writes its ` +
                "lock itself when it starts."
            );
        });

        test("a path the filesystem refuses to read names the path and the filesystem's reason, and says to check its permissions", () =>
        {
            const reason = `EACCES: permission denied, open '${STATUS_PATH}'`;
            const error = new QueueInstanceFileError("status-file", STATUS_PATH, { problem: "unreadable", reason: reason });

            expect(error.message).toBe(
                `The queue supervisor's status file at '${STATUS_PATH}' cannot be read: ${reason}. Check that this user ` +
                "can read the file and the directories above it, then run the command again."
            );
        });
    });

    describe("the database driver's errors — tables and rows", () =>
    {
        test("QueueTablesMissingError names the tables and the command that creates them", () =>
        {
            const error = new QueueTablesMissingError("database", ["jobs", "failed_jobs"]);

            expect(error.message).toBe(
                "Queue connection 'database' is missing one or more of its tables: jobs, failed_jobs. Create them with " +
                "'queue:install-tables --connection=database', adding '--print' to see the SQL."
            );
            expect([error.connectionName, error.tableNames]).toEqual(["database", ["jobs", "failed_jobs"]]);
        });

        test("QueueTableMismatchError names the table with its schema, the columns it lacks, the setting to change and the table to drop", () =>
        {
            const error = new QueueTableMismatchError("database", "jobs", UNUSABLE_JOBS_TABLE);

            expect(error.message).toBe(
                "Queue connection 'database' cannot use 'public.jobs', which its table name 'jobs' reaches on the search " +
                "path: it is not in the shape queue connection 'database' needs, since it lacks the columns reserved_by, " +
                "lease_expires_at. Nothing was changed. Bring the table back to that shape, which 'bun voltis " +
                "queue:install-tables --connection=database --print' shows, give queue connection 'database' another " +
                "table with the setting queue.connections.database.tables.jobs, or drop 'public.jobs' and run 'bun voltis " +
                "queue:install-tables --connection=database' again, which loses the rows it holds."
            );
            expect([error.connectionName, error.schemaName, error.tableName, error.relationKind, error.missingColumns])
                .toEqual(["database", "public", "jobs", "table", ["reserved_by", "lease_expires_at"]]);
        });

        test("InvalidJobRowError names the job and its connection, then the problem with its columns", () =>
        {
            const error = new InvalidJobRowError("database", JOB_ID, "Its attempts column is negative.");

            expect(error.message).toBe(`Job '${JOB_ID}' on queue connection 'database' cannot run. Its attempts column is negative.`);
            expect([error.connectionName, error.jobId, error.problem]).toEqual(["database", JOB_ID, "Its attempts column is negative."]);
        });
    });

    describe("the worker's errors — sync chains, leases and the lease thread", () =>
    {
        test("SyncJobDepthExceededError names the depth and the most recent jobs, oldest first, so the cycle reads off it", () =>
        {
            const error = new SyncJobDepthExceededError(100, ["OrderPlacedJob", "SendReceiptJob", "OrderPlacedJob"]);

            expect(error.message).toBe(
                "A chain of jobs on a sync connection, each queueing the next, passed 100 levels, which is almost always a " +
                "cycle. The most recent jobs, oldest first: OrderPlacedJob \u2192 SendReceiptJob \u2192 OrderPlacedJob. " +
                "Break the cycle. A worker has no such limit, since each job it runs was queued, not called."
            );
            expect([error.maximumDepth, error.recentJobNames]).toEqual([100, ["OrderPlacedJob", "SendReceiptJob", "OrderPlacedJob"]]);
        });

        test("LeaseRenewalUnconfirmedError says the renewal's outcome is not known, rather than that the lease was lost", () =>
        {
            const error = new LeaseRenewalUnconfirmedError(JOB_ID);

            expect(error.message).toBe(
                `The lease on job '${JOB_ID}' was sent for renewal, but the database reported no count of the rows the ` +
                "renewal changed, so whether the lease was renewed is not known."
            );
            expect(error.jobId).toBe(JOB_ID);
        });

        test("LeaseThreadStartError names the connection and the reason, and says the worker takes no job", () =>
        {
            const error = new LeaseThreadStartError("database", "the thread did not report that it was ready.");

            expect(error.message).toBe(
                "The worker for queue connection 'database' could not start the thread that keeps its jobs' leases, so " +
                "it takes no job: the thread did not report that it was ready."
            );
            expect([error.connectionName, error.reason]).toEqual(["database", "the thread did not report that it was ready."]);
        });

        test("QueueStoreUnreachableError names the queue connection, the database connection and the reason, and says a worker would wait rather than fail", () =>
        {
            const error = new QueueStoreUnreachableError("emails", "primary", "connect ECONNREFUSED 127.0.0.1:5432.");

            expect(error.message).toBe(
                "The check of queue connection 'emails' could not reach database connection 'primary', where it keeps " +
                "its jobs, so it could not check the connection's tables: connect ECONNREFUSED 127.0.0.1:5432. A worker " +
                "started on this connection now would not fail: it would take no jobs, and keep trying to reach the " +
                "store, logging each failed try, until it can. Check that the database is running and reachable from " +
                "this host, and that its settings in config/database.ts are correct."
            );
            expect([error.connectionName, error.storeConnectionName, error.reason])
                .toEqual(["emails", "primary", "connect ECONNREFUSED 127.0.0.1:5432."]);
        });

        test("QueueStoreUnreachableError for a store with no database connection says its store", () =>
        {
            const error = new QueueStoreUnreachableError("emails", null, "the store did not answer.");

            expect(error.message).toStartWith(
                "The check of queue connection 'emails' could not reach its store, so it could not check the " +
                "connection's tables: the store did not answer."
            );
            expect(error.storeConnectionName).toBeNull();
        });

        test("LeaseThreadBootRefusedError says why the boot was refused and the two ways to start a worker that hand the thread over", () =>
        {
            expect(new LeaseThreadBootRefusedError().message).toBe(
                "A queue worker's lease thread tried to boot the application, and was refused. The thread re-runs the " +
                "entry file that started the worker, and that file must hand the thread over before it boots anything; " +
                "otherwise the thread would load every module again, and could start a second HTTP server. Call " +
                "`app.runFromCommandLine()` from the entry file, or start the worker with `bun voltis queue:work`: both " +
                "hand the thread over first."
            );
        });
    });
});
