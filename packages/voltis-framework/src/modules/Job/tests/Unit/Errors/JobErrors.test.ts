import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { ExceptionHandlerIndex } from "#voltis/modules/ExceptionHandling/ExceptionHandlerIndex";
import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";
import { FrameworkJobRegistrationError } from "#voltis/modules/Job/Errors/FrameworkJobRegistrationError";
import { InvalidBackoffError } from "#voltis/modules/Job/Errors/InvalidBackoffError";
import { InvalidJobClassError } from "#voltis/modules/Job/Errors/InvalidJobClassError";
import { InvalidJobOutcomeError } from "#voltis/modules/Job/Errors/InvalidJobOutcomeError";
import { JobClassNotFoundError } from "#voltis/modules/Job/Errors/JobClassNotFoundError";
import { JobError } from "#voltis/modules/Job/Errors/JobError";
import { JobPayloadError } from "#voltis/modules/Job/Errors/JobPayloadError";
import { JobTimedOutError } from "#voltis/modules/Job/Errors/JobTimedOutError";
import { JobWorkerLostError } from "#voltis/modules/Job/Errors/JobWorkerLostError";
import type { FrameworkJobRegistrationReason } from "#voltis/modules/Job/Types/FrameworkJobRegistrationReason";
import type { InvalidJobClassReason } from "#voltis/modules/Job/Types/InvalidJobClassReason";
import type { JobPayloadRefusalReason } from "#voltis/modules/Job/Types/JobPayloadRefusalReason";
import type { QueuedClassRole } from "#voltis/modules/Job/Types/QueuedClassRole";
import type { WorkerLossReason } from "#voltis/modules/Job/Types/WorkerLossReason";

/**
 * The Job module's errors, as one family: each concrete class carries
 * the minification-safe name pair and a stable `job-` code, and one
 * mapping on `JobError` catches every one of them. A row per class; the
 * completeness check fails when a class lands in Errors/ without one.
 * Messages name classes, keys, paths and reasons, never a payload's
 * values: no constructor here takes a value to name.
 */

type ErrorCatalogueEntry = {
    readonly className: string;
    readonly errorClass: { readonly displayName: string };
    readonly expectedCode: string;
    readonly construct: () => JobError;
};

const ERROR_CATALOGUE: readonly ErrorCatalogueEntry[] = [
    {
        className: "FrameworkJobRegistrationError",
        errorClass: FrameworkJobRegistrationError,
        expectedCode: "job-framework-registration",
        construct: () => new FrameworkJobRegistrationError("PruneFinishedJobsJob", "duplicate-name"),
    },
    {
        className: "InvalidBackoffError",
        errorClass: InvalidBackoffError,
        expectedCode: "job-backoff-invalid",
        construct: () => new InvalidBackoffError("a ceiling below its start."),
    },
    {
        className: "InvalidJobClassError",
        errorClass: InvalidJobClassError,
        expectedCode: "job-class-invalid",
        construct: () => new InvalidJobClassError("SendReceiptJob", "not-transient", "job"),
    },
    {
        className: "InvalidJobOutcomeError",
        errorClass: InvalidJobOutcomeError,
        expectedCode: "job-outcome-invalid",
        construct: () => new InvalidJobOutcomeError("a retry's wait must be a Duration."),
    },
    {
        className: "JobClassNotFoundError",
        errorClass: JobClassNotFoundError,
        expectedCode: "job-class-not-found",
        construct: () => new JobClassNotFoundError("modules/Orders/Application/Jobs/SendReceiptJob.ts#SendReceiptJob", "job"),
    },
    {
        className: "JobPayloadError",
        errorClass: JobPayloadError,
        expectedCode: "job-payload-invalid",
        construct: () => new JobPayloadError("payload.order", "request-owned", "job"),
    },
    {
        className: "JobTimedOutError",
        errorClass: JobTimedOutError,
        expectedCode: "job-timed-out",
        construct: () => new JobTimedOutError("SendReceiptJob", 30_000),
    },
    {
        className: "JobWorkerLostError",
        errorClass: JobWorkerLostError,
        expectedCode: "job-worker-lost",
        construct: () => new JobWorkerLostError("SendReceiptJob", "lease-lost"),
    },
];

const catalogueRows = ERROR_CATALOGUE.map((entry) => [entry.className, entry] as const);

/**
 * Every error's constructor takes `{ cause }`, as the Result-usage rules ask
 * of every error class, so whichever failure one of them wraps stays on it.
 */
const CAUSE_KEEPING_ERRORS: readonly (readonly [string, (options: { cause?: unknown }) => JobError])[] = [
    [
        "JobClassNotFoundError",
        (options) => new JobClassNotFoundError("modules/Orders/Application/Jobs/SendReceiptJob.ts#SendReceiptJob", "job", options),
    ],
    [
        "JobPayloadError",
        (options) => new JobPayloadError("payload.placedAt", "malformed-temporal", "job", options),
    ],
    [
        "FrameworkJobRegistrationError",
        (options) => new FrameworkJobRegistrationError("PruneFinishedJobsJob", "duplicate-name", options),
    ],
    ["InvalidBackoffError", (options) => new InvalidBackoffError("`from` must be positive.", options)],
    ["InvalidJobClassError", (options) => new InvalidJobClassError("SendReceiptJob", "not-a-job", "job", options)],
    ["InvalidJobOutcomeError", (options) => new InvalidJobOutcomeError("the wait has months.", options)],
    ["JobTimedOutError", (options) => new JobTimedOutError("SendReceiptJob", 5_000, options)],
    ["JobWorkerLostError", (options) => new JobWorkerLostError("SendReceiptJob", "attempts-used", options)],
];

const CLASS_NAME = "SendReceiptJob";

const ROLE_PHRASES: readonly (readonly [QueuedClassRole, string])[] = [
    ["job", "cannot run as a job"],
    ["listener", "cannot run as a queued listener"],
    ["event", "cannot be queued for a listener"],
];

const INVALID_CLASS_SENTENCES: readonly (readonly [InvalidJobClassReason, string])[] = [
    ["not-a-job", "it does not extend Job."],
    ["not-a-listener", "it does not extend Listener, or declares no handle() method."],
    ["not-an-event", "it is not an application event, and only an application event is queued for a listener."],
    [
        "not-transient",
        "it is bound as a singleton or request-scoped, and a job's payload and context live on its instance, " +
        "so each attempt needs a fresh one. Remove the binding.",
    ],
    [
        "ambiguous",
        "another class under modules/ or shared/ has the same name, and a worker could not tell which one to load. " +
        "Rename one of them.",
    ],
    [
        "unexported",
        "its file does not export it, so a production build would not register it. Declare it as " +
        "`export class SendReceiptJob`.",
    ],
    [
        "unscanned",
        "the container knows no such class among those scanned from modules/ and shared/ (in a production build, " +
        "among those the build registered), so a worker could not find it again. Declare it in a file under " +
        "modules/ or shared/.",
    ],
    [
        "unreadable-handle-parameters",
        "it inherits a handle() that takes parameters, and the container reads parameters only off a class's own " +
        "methods. Declare handle() on the class itself.",
    ],
    [
        "framework-handle-parameters",
        "it is one of the framework's own jobs, whose class the container does not scan, so no parameters can be " +
        "injected into its handle(). Take its dependencies through its constructor, from the factory it is " +
        "registered with, and declare handle() with no parameters.",
    ],
    [
        "not-a-framework-job",
        "it was queued as one of the framework's own jobs, and it is not registered as one. A framework module " +
        "registers each of its jobs with the framework job registry.",
    ],
];

const invalidClassMessageRows = ROLE_PHRASES.flatMap(([role, rolePhrase]) =>
    INVALID_CLASS_SENTENCES.map(([reason, sentence]) => [role, reason, rolePhrase, sentence] as const)
);

const NOT_FOUND_CLASS_KEY = "modules/Orders/Application/Jobs/SendReceiptJob.ts#SendReceiptJob";

const NOT_FOUND_ROLE_NOUNS: readonly (readonly [QueuedClassRole, string])[] = [
    ["job", "job class"],
    ["listener", "queued listener class"],
    ["event", "event class"],
];

/** Each refusal's sentence as a job's payload words it. */
const PAYLOAD_REFUSAL_SENTENCES: readonly (readonly [JobPayloadRefusalReason, string])[] = [
    ["undefined", "it is undefined. Leave the key out, or use null."],
    ["not-finite", "it is NaN or an infinity, which JSON cannot hold."],
    ["bigint", "it is a bigint, which JSON cannot hold. Send it as a string."],
    ["date", "it is a Date. Send an Instant instead."],
    ["collection", "it is a Map or a Set. Send an array or a plain object instead."],
    ["function", "it is a function."],
    ["symbol", "it is a symbol."],
    [
        "class-instance",
        "it is a class instance. Carry plain data, such as a value object's own value, and rebuild the object " +
        "inside the job.",
    ],
    [
        "request-owned",
        "it is an object the ORM handed out, which belongs to the request that read it. Carry its id and load it " +
        "inside the job, or carry a plain copy from copyOf().",
    ],
    ["cycle", "it refers back to itself."],
    ["too-deep", "it is nested too deeply to store."],
    ["sparse-array", "it is an array with holes, which JSON would turn into nulls."],
    ["array-property", "it is an array with properties of its own beside its elements, which JSON would drop."],
    ["symbol-key", "it has a symbol key, which JSON would drop."],
    ["accessor", "it is a getter or a setter. Send the value itself."],
    ["lone-surrogate", "it holds a lone surrogate, half of a UTF-16 pair, which has no UTF-8 form."],
    ["nul", "it holds a NUL character, which the database cannot store in a document."],
    ["dangerous-key", "it has a prototype-polluting key, an own __proto__ or a constructor.prototype."],
    ["reserved-key", "it uses a key reserved for tagging temporal values."],
    ["unknown-tag", "it has a tag this code does not know, so a newer process may have queued it."],
    ["malformed-temporal", "it is a temporal value this code cannot read."],
    [
        "malformed-event",
        "it is not in the form the queue stores an event in, so other code wrote it or it was edited by hand.",
    ],
];

const WORKER_LOSS_MESSAGES: readonly (readonly [WorkerLossReason, string])[] = [
    [
        "attempts-used",
        "The worker running the last attempt of job 'SendReceiptJob' was lost before the attempt finished, so the " +
        "job may have done its work. It has no attempts left.",
    ],
    [
        "lease-lost",
        "The worker running job 'SendReceiptJob' was lost or stopped before the attempt finished, so the job may " +
        "have done its work. It declares LeaseLost.Fail, so it does not run again.",
    ],
    [
        "run-once-started",
        "The worker running job 'SendReceiptJob' was lost or stopped after the job started, so the job may have " +
        "done its work. It runs once, so it does not run again.",
    ],
    [
        "run-once-reclaims-used",
        "Job 'SendReceiptJob' runs once, and every worker that took it was lost before it started, so it never " +
        "ran. It is left for someone to retry.",
    ],
];

const REPORT_REQUEST =
    "This is a bug in Voltis itself, not in your application, so there is nothing to change in your code. " +
    "Please report it to the Voltis maintainers, with this message.";

const REGISTRATION_SENTENCES: readonly (readonly [FrameworkJobRegistrationReason, string])[] = [
    ["not-a-job", "its class does not extend Job."],
    ["invalid-name", "its name must be a plain class name, since a worker reads the job's name back off its key."],
    ["duplicate-name", "another framework job is already registered under that name."],
    ["duplicate-class", "its class is already registered."],
    [
        "no-transient-factory",
        "its class has no transient framework factory on the container. Register one with " +
        "registerFrameworkTransientFactory() first, so each attempt gets a fresh instance.",
    ],
    [
        "exception-handler-not-registered",
        "the exception handler its class names has no framework factory on the container. Register " +
        "one first, so the handler can be built in a built app as it is in development.",
    ],
];

describe("Job module errors", () =>
{
    describe("the family base — JobError", () =>
    {
        test.each(catalogueRows)("%s is a JobError and a real Error", (_, entry) =>
        {
            const error = entry.construct();

            expect(error).toBeInstanceOf(JobError);
            expect(error).toBeInstanceOf(Error);
        });

        test("the base carries the minification-safe displayName", () =>
        {
            expect(JobError.displayName).toBe("JobError");
        });

        test("one mapping on JobError catches every error in the family, through prototype-chain dispatch", () =>
        {
            // The docblock promises `{ exceptions: [JobError], handler }`
            // catches the whole family; the index every channel's
            // resolver uses is what keeps that promise.
            class FamilyHandler {}

            const index = new ExceptionHandlerIndex([{ exceptions: [JobError], handler: FamilyHandler }]);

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
        test.each(catalogueRows)("%s advertises its exact code, under the job- prefix", (_, entry) =>
        {
            const code = entry.construct().code;

            expect(code).toBe(entry.expectedCode);
            expect(code.startsWith("job-")).toBe(true);
        });

        test("codes are unique across the family, so a log query or an alert rule can match on one alone", () =>
        {
            const codes = ERROR_CATALOGUE.map((entry) => entry.expectedCode);

            expect(new Set(codes).size).toBe(codes.length);
        });

        test("each class declares its code as a literal, so a switch over codes narrows at compile time", () =>
        {
            // The annotations are the pin, held by `bun run typecheck`:
            // widening a declaration back to `string` makes them illegal.
            const classCode: "job-class-invalid" = new InvalidJobClassError(CLASS_NAME, "not-a-job", "job").code;
            const payloadCode: "job-payload-invalid" = new JobPayloadError("payload", "nul", "job").code;
            const lostCode: "job-worker-lost" = new JobWorkerLostError(CLASS_NAME, "lease-lost").code;
            const registrationCode: "job-framework-registration" =
                new FrameworkJobRegistrationError(CLASS_NAME, "not-a-job").code;

            expect([classCode, payloadCode, lostCode, registrationCode]).toEqual([
                "job-class-invalid",
                "job-payload-invalid",
                "job-worker-lost",
                "job-framework-registration",
            ]);
        });
    });

    describe("cause chaining", () =>
    {
        test.each(CAUSE_KEEPING_ERRORS)("%s keeps the failure it wraps as its cause", (_, construct) =>
        {
            const cause = new Error("the import that failed");

            expect(construct({ cause: cause }).cause).toBe(cause);
        });

        test("every error in the catalogue takes a cause", () =>
        {
            expect(CAUSE_KEEPING_ERRORS.map(([className]) => className).toSorted())
                .toEqual(ERROR_CATALOGUE.map((entry) => entry.className).toSorted());
        });

        test.each(CAUSE_KEEPING_ERRORS)("%s built without a cause has none, rather than an empty one", (_, construct) =>
        {
            expect(construct({}).cause).toBeUndefined();
            expect(Object.hasOwn(construct({}), "cause")).toBe(false);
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
                .filter((className) => className !== "JobError")
                .toSorted();

            const classNamesInCatalogue = ERROR_CATALOGUE.map((entry) => entry.className).toSorted();

            expect(classNamesInCatalogue).toEqual(classNamesInDirectory);
            expect(classNamesInCatalogue.length).toBe(8);
        });
    });

    describe("InvalidJobClassError — the class, the part it plays and why", () =>
    {
        test.each(invalidClassMessageRows)(
            "a class refused as a %s for %s says so in one sentence, naming the class",
            (role, reason, rolePhrase, sentence) =>
            {
                const error = new InvalidJobClassError(CLASS_NAME, reason, role);

                expect(error.message).toBe(`'SendReceiptJob' ${rolePhrase}: ${sentence}`);
                expect(error.className).toBe(CLASS_NAME);
                expect(error.reason).toBe(reason);
                expect(error.role).toBe(role);
            }
        );

        test("the sentence tables cover every reason and role, so a new reason cannot ship without its wording pinned", () =>
        {
            const everyReason: Record<InvalidJobClassReason, true> = {
                "not-a-job": true,
                "not-a-listener": true,
                "not-an-event": true,
                "not-transient": true,
                "ambiguous": true,
                "unexported": true,
                "unscanned": true,
                "unreadable-handle-parameters": true,
                "framework-handle-parameters": true,
                "not-a-framework-job": true,
            };
            const everyRole: Record<QueuedClassRole, true> = { job: true, listener: true, event: true };

            const reasonsInTable: readonly string[] = INVALID_CLASS_SENTENCES.map(([reason]) => reason).toSorted();
            const rolesInTable: readonly string[] = ROLE_PHRASES.map(([role]) => role).toSorted();

            expect(reasonsInTable).toEqual(Object.keys(everyReason).toSorted());
            expect(rolesInTable).toEqual(Object.keys(everyRole).toSorted());
        });
    });

    describe("JobClassNotFoundError — a key this process does not know", () =>
    {
        test.each(NOT_FOUND_ROLE_NOUNS)("for a %s, the message names the kind of class and the key, and why it can happen", (role, noun) =>
        {
            const error = new JobClassNotFoundError(NOT_FOUND_CLASS_KEY, role);

            expect(error.message).toBe(
                `No ${noun} is known for 'modules/Orders/Application/Jobs/SendReceiptJob.ts#SendReceiptJob'. ` +
                "The class may have moved or been renamed since the work was queued, or this worker may be running " +
                "older code than the process that queued it."
            );
            expect(error.classKey).toBe(NOT_FOUND_CLASS_KEY);
            expect(error.role).toBe(role);
        });
    });

    describe("JobPayloadError — where in the payload, and why, never the value", () =>
    {
        test.each(PAYLOAD_REFUSAL_SENTENCES)("a job's payload refused as %s names the path and the reason", (reason, sentence) =>
        {
            const error = new JobPayloadError("payload.order.lines[2]", reason, "job");

            expect(error.message).toBe(`A job's payload cannot carry payload.order.lines[2]: ${sentence}`);
            expect(error.path).toBe("payload.order.lines[2]");
            expect(error.reason).toBe(reason);
            expect(error.kind).toBe("job");
        });

        test("one of the framework's own jobs is worded as a job, since it is one in every way but how it is found", () =>
        {
            const error = new JobPayloadError("payload.cutoff", "class-instance", "framework");

            expect(error.message).toBe(
                "A job's payload cannot carry payload.cutoff: it is a class instance. Carry plain data, such as a " +
                "value object's own value, and rebuild the object inside the job."
            );
            expect(error.kind).toBe("framework");
        });

        test("an event queued for a listener is worded for the event and the listener that receives it", () =>
        {
            const classInstance = new JobPayloadError("WelcomeEvent.plan", "class-instance", "listener");
            const requestOwned = new JobPayloadError("WelcomeEvent.user", "request-owned", "listener");
            const malformed = new JobPayloadError("WelcomeEvent", "malformed-event", "listener");

            expect(classInstance.message).toBe(
                "An event queued for a listener cannot carry WelcomeEvent.plan: it is a class instance. Carry plain " +
                "data, such as a value object's own value, and rebuild the object inside the listener."
            );
            expect(requestOwned.message).toBe(
                "An event queued for a listener cannot carry WelcomeEvent.user: it is an object the ORM handed out, " +
                "which belongs to the request that read it. Carry its id and load it inside the listener, or carry a " +
                "plain copy from copyOf()."
            );
            expect(malformed.message).toBe(
                "An event queued for a listener cannot carry WelcomeEvent: it is not in the form the queue stores an " +
                "event in, so other code wrote it or it was edited by hand."
            );
        });

        test("the sentence table covers every refusal reason", () =>
        {
            const everyReason: Record<JobPayloadRefusalReason, true> = {
                "undefined": true,
                "not-finite": true,
                "bigint": true,
                "date": true,
                "collection": true,
                "function": true,
                "symbol": true,
                "class-instance": true,
                "request-owned": true,
                "cycle": true,
                "too-deep": true,
                "sparse-array": true,
                "array-property": true,
                "symbol-key": true,
                "accessor": true,
                "lone-surrogate": true,
                "nul": true,
                "dangerous-key": true,
                "reserved-key": true,
                "unknown-tag": true,
                "malformed-temporal": true,
                "malformed-event": true,
            };

            const reasonsInTable: readonly string[] = PAYLOAD_REFUSAL_SENTENCES.map(([reason]) => reason).toSorted();

            expect(reasonsInTable).toEqual(Object.keys(everyReason).toSorted());
        });
    });

    describe("JobTimedOutError — the job and the timeout it passed", () =>
    {
        test("names the job and its timeout in milliseconds, and carries both as fields", () =>
        {
            const error = new JobTimedOutError(CLASS_NAME, 30_000);

            expect(error.message).toBe("Job 'SendReceiptJob' passed its timeout of 30000ms.");
            expect(error.jobName).toBe(CLASS_NAME);
            expect(error.timeoutMs).toBe(30_000);
        });
    });

    describe("JobWorkerLostError — why a job will not run again after its worker was lost", () =>
    {
        test.each(WORKER_LOSS_MESSAGES)("for %s, the message says whether the job may have done its work", (reason, message) =>
        {
            const error = new JobWorkerLostError(CLASS_NAME, reason);

            expect(error.message).toBe(message);
            expect(error.jobName).toBe(CLASS_NAME);
            expect(error.reason).toBe(reason);
        });

        test("only the reclaims-used reason says the job never ran; every other reason says it may have done its work", () =>
        {
            // A `failed()` hook reads the message to decide whether to
            // check for the job's effect: the two kinds must not blur.
            for (const [reason, message] of WORKER_LOSS_MESSAGES)
            {
                expect(message.includes("may have done its work")).toBe(reason !== "run-once-reclaims-used");
                expect(message.includes("never ran")).toBe(reason === "run-once-reclaims-used");
            }
        });
    });

    describe("FrameworkJobRegistrationError — the framework's own wiring, never the application's", () =>
    {
        test.each(REGISTRATION_SENTENCES)("for %s, the message names the job and the reason, then asks for a bug report", (reason, sentence) =>
        {
            const error = new FrameworkJobRegistrationError("PruneFinishedJobsJob", reason);

            expect(error.message).toBe(
                `The framework job 'PruneFinishedJobsJob' cannot be registered: ${sentence} ${REPORT_REQUEST}`
            );
            expect(error.message.endsWith(REPORT_REQUEST)).toBe(true);
            expect(error.jobName).toBe("PruneFinishedJobsJob");
            expect(error.reason).toBe(reason);
        });
    });

    describe("InvalidBackoffError and InvalidJobOutcomeError — the detail after a fixed lead", () =>
    {
        test("each prefixes the detail it is given, so the message says which value was refused", () =>
        {
            expect(new InvalidBackoffError("a ceiling below its start.").message)
                .toBe("Invalid backoff: a ceiling below its start.");
            expect(new InvalidJobOutcomeError("a retry's wait must be a Duration.").message)
                .toBe("Invalid job outcome: a retry's wait must be a Duration.");
        });
    });
});
