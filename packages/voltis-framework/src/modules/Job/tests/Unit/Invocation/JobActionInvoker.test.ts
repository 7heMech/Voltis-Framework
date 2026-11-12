import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Job } from "@voltis/modules/Application/Job";
import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import { InvalidJobClassError } from "@voltis/modules/Job/Errors/InvalidJobClassError";
import { JobExceptionHandler } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandler";
import type { JobExceptionHandlerConstructor } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import { JobActionInvoker, type JobInvocation } from "@voltis/modules/Job/Invocation/JobActionInvoker";
import type { JobContext } from "@voltis/modules/Job/JobContext";
import { JobOutcome } from "@voltis/modules/Job/JobOutcome";
import type { JobClass } from "@voltis/modules/Job/Types/JobClass";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { TestJobContexts } from "@voltis/modules/Testing/Internal/Job/TestJobContexts";
import {
    createTestClassMetadata,
    createTestParameterMetadata,
    createTestServiceContainer,
    createTestServiceContainerWith,
} from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import {
    type CapturingTransport,
    flushTestLogger,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * `JobActionInvoker` builds a job through the container, binds the
 * attempt's payload and context onto it, and runs `handle()` with its
 * parameters resolved from the scanned metadata, `JobContext` among them
 * as a framework-provided type. Every call builds a fresh instance. A
 * `handle()` the container recorded no parameters for runs with none,
 * unless it declares some, which would otherwise reach the job as
 * `undefined`. The job's own exception handler gets the first chance at
 * a failure, and a handler that crashes never replaces the failure.
 */

/** The name the kernel reads from the class key, which differs here from the classes' identifiers on purpose. */
const JOB_NAME = "SendReceiptJob";

const CRASH_MESSAGE = "A job's exception handler crashed, so the next layer decides.";

class RecordingMailer
{
    public readonly sent: string[] = [];

    public send(orderId: string): void
    {
        this.sent.push(orderId);
    }
}

class AuditTrail
{
    public readonly entries: string[] = [];
}

type HandleObservation = {
    readonly instance: object;
    readonly constructorAuditTrail: AuditTrail | null;
    readonly handleArguments: readonly unknown[];
    readonly payload: unknown;
    readonly context: unknown;
};

type FailedObservation = {
    readonly instance: object;
    readonly error: unknown;
    readonly payload: unknown;
    readonly context: unknown;
};

const handleObservations: HandleObservation[] = [];
const failedObservations: FailedObservation[] = [];

/**
 * Constructor and `handle()` injection. `handle()` declares its context
 * first and under a name of its own, so only matching by declared type
 * hands it the right value.
 */
class ReceiptJob extends Job<{ readonly orderId: string }>
{
    public constructor(private readonly auditTrail: AuditTrail)
    {
        super();
    }

    public async handle(attempt: JobContext, mailer: RecordingMailer, auditTrail: AuditTrail): Promise<void>
    {
        mailer.send(this.payload.orderId);
        handleObservations.push({
            instance: this,
            constructorAuditTrail: this.auditTrail,
            handleArguments: [attempt, mailer, auditTrail],
            payload: this.payload,
            context: this.context,
        });
    }

    public override async failed(error: unknown): Promise<void>
    {
        failedObservations.push({ instance: this, error: error, payload: this.payload, context: this.context });
    }
}

const RECEIPT_JOB_METADATA = createTestClassMetadata({
    className: "ReceiptJob",
    constructorParameters: [createTestParameterMetadata({ name: "auditTrail", declaredTypeName: "AuditTrailInterface" })],
    methodParameters: new Map([
        ["handle", [
            createTestParameterMetadata({ name: "attempt", declaredTypeName: "JobContext" }),
            createTestParameterMetadata({ name: "mailer", declaredTypeName: "ReceiptMailerInterface" }),
            createTestParameterMetadata({ name: "auditTrail", declaredTypeName: "AuditTrailInterface" }),
        ]],
    ]),
});

/** A `handle()` declared with parameters, on a class the container scanned nothing for. */
class UnscannedReceiptJob extends Job<{ readonly orderId: string }>
{
    public static handleRuns: number = 0;

    public async handle(_mailer: RecordingMailer): Promise<void>
    {
        UnscannedReceiptJob.handleRuns += 1;
    }
}

/** A base declaring `handle()` with a parameter, and a scanned subclass that inherits it. */
class ParameterisedReceiptJobBase extends Job<{ readonly orderId: string }>
{
    public static handleRuns: number = 0;

    public async handle(_mailer: RecordingMailer): Promise<void>
    {
        ParameterisedReceiptJobBase.handleRuns += 1;
    }
}

class InheritingReceiptJob extends ParameterisedReceiptJobBase {}

/** A base declaring `handle()` with no parameters, and a scanned subclass that inherits it. */
class ParameterlessReceiptJobBase extends Job<{ readonly orderId: string }>
{
    public async handle(...handleArguments: readonly unknown[]): Promise<void>
    {
        handleObservations.push({
            instance: this,
            constructorAuditTrail: null,
            handleArguments: handleArguments,
            payload: this.payload,
            context: this.context,
        });
    }
}

class InheritingParameterlessReceiptJob extends ParameterlessReceiptJobBase {}

/** A job built by a transient framework factory, as the framework's own jobs are, with no scanned metadata. */
class PruneProbeJob extends Job
{
    public constructor(private readonly auditTrail: AuditTrail)
    {
        super();
    }

    public async handle(...handleArguments: readonly unknown[]): Promise<void>
    {
        handleObservations.push({
            instance: this,
            constructorAuditTrail: this.auditTrail,
            handleArguments: handleArguments,
            payload: this.payload,
            context: this.context,
        });
    }
}

/** A job whose constructor needs a contract nothing binds. */
class UnwirableReceiptJob extends Job
{
    public static handleRuns: number = 0;

    public constructor(public readonly ledger: unknown)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        UnwirableReceiptJob.handleRuns += 1;
    }
}

/** A job that builds, then asks `handle()` for a contract nothing binds. */
class UnwirableHandleReceiptJob extends Job
{
    public static constructions: number = 0;
    public static handleRuns: number = 0;

    public constructor()
    {
        super();
        UnwirableHandleReceiptJob.constructions += 1;
    }

    public async handle(_ledger: unknown): Promise<void>
    {
        UnwirableHandleReceiptJob.handleRuns += 1;
    }
}

let capturedLogs: { readonly transport: CapturingTransport; readonly restore: () => void };

beforeEach(() =>
{
    handleObservations.length = 0;
    failedObservations.length = 0;
    UnscannedReceiptJob.handleRuns = 0;
    ParameterisedReceiptJobBase.handleRuns = 0;
    UnwirableReceiptJob.handleRuns = 0;
    UnwirableHandleReceiptJob.constructions = 0;
    UnwirableHandleReceiptJob.handleRuns = 0;
    capturedLogs = installCapturingLogger();
});

afterEach(() =>
{
    capturedLogs.restore();
});

/** The container a scanned app would give these jobs: their metadata, and the contracts they ask for bound. */
function appContainer(): ServiceContainer
{
    const serviceContainer = createTestServiceContainerWith({
        classMetadataEntries: [
            RECEIPT_JOB_METADATA,
            createTestClassMetadata({ className: "InheritingReceiptJob" }),
            createTestClassMetadata({ className: "InheritingParameterlessReceiptJob" }),
            createTestClassMetadata({
                className: "UnwirableReceiptJob",
                constructorParameters: [createTestParameterMetadata({ name: "ledger", declaredTypeName: "LedgerInterface" })],
            }),
            createTestClassMetadata({
                className: "UnwirableHandleReceiptJob",
                methodParameters: new Map([
                    ["handle", [createTestParameterMetadata({ name: "ledger", declaredTypeName: "LedgerInterface" })]],
                ]),
            }),
        ],
    });

    serviceContainer.bind("ReceiptMailerInterface", RecordingMailer);
    serviceContainer.requestScoped("AuditTrailInterface", AuditTrail);

    return serviceContainer;
}

function attemptContext(): JobContext
{
    return TestJobContexts.of({ jobName: JOB_NAME, queue: "receipts", connection: "database" });
}

function invocationOf(
    jobClass: JobClass,
    serviceContainer: ServiceContainer,
    overrides: {
        readonly payload?: unknown;
        readonly store?: RequestScopedInstanceStore;
        readonly isFrameworkJob?: boolean;
    } = {}
): JobInvocation
{
    return {
        jobClass: jobClass,
        isFrameworkJob: overrides.isFrameworkJob ?? false,
        // A `null` payload is a job's real payload, so only a missing key takes the default.
        payload: Object.hasOwn(overrides, "payload") ? overrides.payload : { orderId: "order-77" },
        context: attemptContext(),
        attemptLogContext: TestJobContexts.logContextOf(attemptContext()),
        serviceContainer: serviceContainer,
        requestScopedInstanceStore: overrides.store ?? serviceContainer.createRequestScopedInstanceStore(),
    };
}

function asJobClass(jobClass: abstract new (...constructorArguments: never[]) => Job<unknown>): JobClass
{
    return jobClass as unknown as JobClass;
}

async function queueRecords(): Promise<readonly LogRecord[]>
{
    await flushTestLogger();

    return capturedLogs.transport.records().filter((record) => record.channel === "Queue");
}

function onlyObservation(): HandleObservation
{
    expect(handleObservations).toHaveLength(1);

    return handleObservations[0] as HandleObservation;
}

describe("JobActionInvoker.invokeHandle — building the job and running handle()", () =>
{
    test("the job is built with its constructor's dependencies, and handle() gets its own, JobContext matched by its declared type", async () =>
    {
        const serviceContainer = appContainer();
        const invocation = invocationOf(asJobClass(ReceiptJob), serviceContainer);

        await new JobActionInvoker().invokeHandle(invocation);

        const observation = onlyObservation();
        const [contextArgument, mailerArgument, auditTrailArgument] = observation.handleArguments;

        // handle() declares the context first, as `attempt`, so a
        // positional or name-based provider would hand it the wrong value.
        expect(contextArgument).toBe(invocation.context);
        expect(mailerArgument).toBeInstanceOf(RecordingMailer);
        expect((mailerArgument as RecordingMailer).sent).toEqual(["order-77"]);
        expect(auditTrailArgument).toBeInstanceOf(AuditTrail);
        expect(observation.constructorAuditTrail).toBeInstanceOf(AuditTrail);
    });

    test("payload and context are bound before handle() runs, as the very values the attempt carries", async () =>
    {
        const serviceContainer = appContainer();
        const payload = { orderId: "order-77" };
        const invocation = invocationOf(asJobClass(ReceiptJob), serviceContainer, { payload: payload });

        await new JobActionInvoker().invokeHandle(invocation);

        expect(onlyObservation().payload).toBe(payload);
        expect(onlyObservation().context).toBe(invocation.context);
    });

    test("the constructor and handle() resolve through the attempt's store, so a request-scoped dependency is one instance per attempt", async () =>
    {
        const serviceContainer = appContainer();
        const invoker = new JobActionInvoker();

        await invoker.invokeHandle(invocationOf(asJobClass(ReceiptJob), serviceContainer));
        await invoker.invokeHandle(invocationOf(asJobClass(ReceiptJob), serviceContainer));

        const [firstAttempt, secondAttempt] = handleObservations;

        expect(firstAttempt?.handleArguments[2]).toBe(firstAttempt?.constructorAuditTrail);
        expect(secondAttempt?.handleArguments[2]).toBe(secondAttempt?.constructorAuditTrail);
        expect(secondAttempt?.constructorAuditTrail).not.toBe(firstAttempt?.constructorAuditTrail);
    });

    test("every call builds a fresh instance, even within one store, since payload and context live on the instance", async () =>
    {
        const serviceContainer = appContainer();
        const store = serviceContainer.createRequestScopedInstanceStore();
        const invoker = new JobActionInvoker();

        await invoker.invokeHandle(invocationOf(asJobClass(ReceiptJob), serviceContainer, { store: store, payload: { orderId: "a" } }));
        await invoker.invokeHandle(invocationOf(asJobClass(ReceiptJob), serviceContainer, { store: store, payload: { orderId: "b" } }));

        expect(handleObservations[0]?.instance).not.toBe(handleObservations[1]?.instance);
        expect(handleObservations.map((observation) => observation.payload)).toEqual([{ orderId: "a" }, { orderId: "b" }]);
    });

    test("it resolves only once handle() has finished, so the attempt's outcome waits for the job's work", async () =>
    {
        const steps: string[] = [];

        class SlowReceiptJob extends Job
        {
            public async handle(): Promise<void>
            {
                await Promise.resolve();
                await Promise.resolve();
                steps.push("handle finished");
            }
        }

        await new JobActionInvoker().invokeHandle(invocationOf(asJobClass(SlowReceiptJob), createTestServiceContainer()));
        steps.push("invokeHandle resolved");

        expect(steps).toEqual(["handle finished", "invokeHandle resolved"]);
    });

    test("a failure thrown by handle() propagates as itself, for the kernel's exception chain", async () =>
    {
        const failure = new Error("mailer unreachable");

        class FailingReceiptJob extends Job
        {
            public async handle(): Promise<void>
            {
                throw failure;
            }
        }

        const rejection = await FailureCapture.rejection(
            () => new JobActionInvoker().invokeHandle(invocationOf(asJobClass(FailingReceiptJob), createTestServiceContainer()))
        );

        expect(rejection).toBe(failure);
    });

    test("a constructor dependency the container cannot resolve rejects the call, inside the guarded path, and handle() never runs", async () =>
    {
        const rejection = await FailureCapture.rejection(
            () => new JobActionInvoker().invokeHandle(invocationOf(asJobClass(UnwirableReceiptJob), appContainer())),
            Error
        );

        expect(rejection.message).toContain("Cannot resolve parameter 'ledger: LedgerInterface' of 'UnwirableReceiptJob'");
        expect(UnwirableReceiptJob.handleRuns).toBe(0);
    });

    test("a handle() parameter the container cannot resolve rejects the call after the job is built, and handle() never runs", async () =>
    {
        const rejection = await FailureCapture.rejection(
            () => new JobActionInvoker().invokeHandle(invocationOf(asJobClass(UnwirableHandleReceiptJob), appContainer())),
            Error
        );

        expect(rejection.message).toContain("Cannot resolve parameter 'ledger: LedgerInterface' of 'UnwirableHandleReceiptJob'");
        expect(UnwirableHandleReceiptJob.constructions).toBe(1);
        expect(UnwirableHandleReceiptJob.handleRuns).toBe(0);
    });
});

describe("JobActionInvoker.invokeHandle — a handle() the container recorded no parameters for", () =>
{
    test("a scanned class inheriting a handle() that takes parameters is refused, naming the job as the kernel names it, and handle() never runs", async () =>
    {
        const rejection = await FailureCapture.rejection(
            () => new JobActionInvoker().invokeHandle(invocationOf(asJobClass(InheritingReceiptJob), appContainer())),
            InvalidJobClassError
        );

        expect(rejection.reason).toBe("unreadable-handle-parameters");
        expect(rejection.role).toBe("job");
        expect(rejection.className).toBe(JOB_NAME);
        expect(rejection.message).toContain("it inherits a handle() that takes parameters");
        expect(ParameterisedReceiptJobBase.handleRuns).toBe(0);
    });

    test("a class the container scanned nothing for, declaring handle() parameters, is refused rather than handed undefined", async () =>
    {
        const rejection = await FailureCapture.rejection(
            () => new JobActionInvoker().invokeHandle(invocationOf(asJobClass(UnscannedReceiptJob), appContainer())),
            InvalidJobClassError
        );

        expect(rejection.reason).toBe("unreadable-handle-parameters");
        expect(rejection.className).toBe(JOB_NAME);
        expect(UnscannedReceiptJob.handleRuns).toBe(0);
    });

    test("an inherited handle() that declares no parameters runs with none, payload and context bound", async () =>
    {
        const invocation = invocationOf(asJobClass(InheritingParameterlessReceiptJob), appContainer());

        await new JobActionInvoker().invokeHandle(invocation);

        expect(onlyObservation().handleArguments).toEqual([]);
        expect(onlyObservation().payload).toBe(invocation.payload);
        expect(onlyObservation().context).toBe(invocation.context);
    });

    test("a framework job is built by its transient framework factory and its handle() runs with no parameters", async () =>
    {
        const serviceContainer = createTestServiceContainer();
        const factoryAuditTrail = new AuditTrail();

        serviceContainer.registerFrameworkTransientFactory(
            PruneProbeJob as unknown as ServiceConstructor<PruneProbeJob>,
            () => new PruneProbeJob(factoryAuditTrail),
            "PruneProbeJob"
        );

        await new JobActionInvoker().invokeHandle(
            invocationOf(asJobClass(PruneProbeJob), serviceContainer, { payload: null, isFrameworkJob: true })
        );

        expect(onlyObservation().constructorAuditTrail).toBe(factoryAuditTrail);
        expect(onlyObservation().handleArguments).toEqual([]);
        expect(onlyObservation().payload).toBeNull();
    });

    test("a framework job declaring handle() parameters is refused with advice for a framework job: dependencies through its constructor, since nothing can inject them", async () =>
    {
        class ParameterisedFrameworkJob extends Job
        {
            public static handleRuns: number = 0;

            public async handle(_auditTrail: AuditTrail): Promise<void>
            {
                ParameterisedFrameworkJob.handleRuns += 1;
            }
        }

        const serviceContainer = createTestServiceContainer();

        serviceContainer.registerFrameworkTransientFactory(
            ParameterisedFrameworkJob,
            () => new ParameterisedFrameworkJob(),
            "ParameterisedFrameworkJob"
        );

        const rejection = await FailureCapture.rejection(
            () => new JobActionInvoker().invokeHandle(
                invocationOf(asJobClass(ParameterisedFrameworkJob), serviceContainer, { isFrameworkJob: true })
            ),
            InvalidJobClassError
        );

        // Regression: a framework job was told it inherits handle(), and to
        // declare handle() on the class itself, which it already does.
        expect(rejection.reason).toBe("framework-handle-parameters");
        expect(rejection.message).toContain("Take its dependencies through its constructor");
        expect(rejection.message).not.toContain("inherits");
        expect(ParameterisedFrameworkJob.handleRuns).toBe(0);
    });
});

describe("JobActionInvoker.invokeFailedHook — the final failure", () =>
{
    test("failed() runs on a fresh instance, with payload and context bound and the failure it follows", async () =>
    {
        const serviceContainer = appContainer();
        const invoker = new JobActionInvoker();
        const failure = new Error("mailer unreachable");
        const invocation = invocationOf(asJobClass(ReceiptJob), serviceContainer);

        await invoker.invokeHandle(invocation);
        await invoker.invokeFailedHook(invocation, failure);

        expect(failedObservations).toHaveLength(1);
        expect(failedObservations[0]?.error).toBe(failure);
        expect(failedObservations[0]?.payload).toBe(invocation.payload);
        expect(failedObservations[0]?.context).toBe(invocation.context);

        // Nothing set in handle() carries over: the hook gets an instance of its own.
        expect(failedObservations[0]?.instance).not.toBe(handleObservations[0]?.instance);
        expect(handleObservations).toHaveLength(1);
    });

    test("a job declaring no failed() gets the base's no-op, which resolves", async () =>
    {
        class PlainReceiptJob extends Job
        {
            public async handle(): Promise<void>
            {
                // Not run by this case.
            }
        }

        await new JobActionInvoker().invokeFailedHook(invocationOf(asJobClass(PlainReceiptJob), createTestServiceContainer()), new Error("x"));

        expect(handleObservations).toEqual([]);
    });

    test("a failure inside failed() propagates as itself, for the kernel to log", async () =>
    {
        const hookFailure = new Error("cleanup failed");

        class FailingCleanupJob extends Job
        {
            public async handle(): Promise<void>
            {
                // Not run by this case.
            }

            public override async failed(): Promise<void>
            {
                throw hookFailure;
            }
        }

        const rejection = await FailureCapture.rejection(
            () => new JobActionInvoker().invokeFailedHook(invocationOf(asJobClass(FailingCleanupJob), createTestServiceContainer()), new Error("x"))
        );

        expect(rejection).toBe(hookFailure);
    });

    test("a job the container cannot build rejects the hook with the wiring error", async () =>
    {
        const rejection = await FailureCapture.rejection(
            () => new JobActionInvoker().invokeFailedHook(invocationOf(asJobClass(UnwirableReceiptJob), appContainer()), new Error("x")),
            Error
        );

        expect(rejection.message).toContain("Cannot resolve parameter 'ledger: LedgerInterface' of 'UnwirableReceiptJob'");
    });
});

describe("JobActionInvoker.runPerJobExceptionHandler — the job's own handler, first in the chain", () =>
{
    test("a job with no handler of its own leaves the decision to the next layer, unreported", async () =>
    {
        class HandlerlessJob extends Job
        {
            public async handle(): Promise<void>
            {
                // Not run by this case.
            }
        }

        class ExplicitlyHandlerlessJob extends HandlerlessJob
        {
            public static override readonly exceptionHandler = null;
        }

        const invoker = new JobActionInvoker();
        const serviceContainer = createTestServiceContainer();

        for (const jobClass of [HandlerlessJob, ExplicitlyHandlerlessJob])
        {
            expect(await invoker.runPerJobExceptionHandler(new Error("x"), invocationOf(asJobClass(jobClass), serviceContainer), false))
                .toEqual({ outcome: null, reported: false });
        }

        expect(await queueRecords()).toEqual([]);
    });

    test("a handler that claims the decision reports first, then renders, each given the failure and the attempt's context", async () =>
    {
        const calls: string[] = [];
        const seen: unknown[] = [];
        const claimedOutcome = JobOutcome.retry(Duration.ofMinutes(5));

        class ClaimingHandler extends JobExceptionHandler
        {
            public override report(error: unknown, context: JobContext): ExceptionReport
            {
                calls.push("report");
                seen.push(error, context);

                return ExceptionReport.warn("receipt failed, retrying in five minutes", { orderId: "order-77" });
            }

            public override async render(error: unknown, context: JobContext): Promise<JobOutcome | null>
            {
                calls.push("render");
                seen.push(error, context);

                return claimedOutcome;
            }
        }

        class HandledJob extends Job
        {
            public static override readonly exceptionHandler = ClaimingHandler;

            public async handle(): Promise<void>
            {
                // Not run by this case.
            }
        }

        const failure = new Error("mailer unreachable");
        const invocation = invocationOf(asJobClass(HandledJob), createTestServiceContainer());

        const resolution = await new JobActionInvoker().runPerJobExceptionHandler(failure, invocation, false);

        expect(resolution.outcome).toBe(claimedOutcome);
        expect(resolution.reported).toBe(true);
        expect(calls).toEqual(["report", "render"]);
        expect(seen).toEqual([failure, invocation.context, failure, invocation.context]);

        const records = await queueRecords();

        expect(records.map((record) => [record.level, record.message, record.context])).toEqual([
            [
                LogLevel.WARN,
                "receipt failed, retrying in five minutes",
                {
                    job: JOB_NAME,
                    jobId: "019a7c1e-0000-7000-8000-000000000001",
                    attempt: 1,
                    maxAttempts: 3,
                    queue: "receipts",
                    connection: "database",
                    worker: TestJobContexts.WORKER_ID,
                    orderId: "order-77",
                },
            ],
        ]);
    });

    test("a reporting-only handler writes the failure's one entry and passes the decision on, marked reported", async () =>
    {
        class AuditingHandler extends JobExceptionHandler
        {
            public override report(): ExceptionReport
            {
                return ExceptionReport.error("receipt failure audited");
            }
        }

        class AuditedJob extends Job
        {
            public static override readonly exceptionHandler = AuditingHandler;

            public async handle(): Promise<void>
            {
                // Not run by this case.
            }
        }

        const resolution = await new JobActionInvoker().runPerJobExceptionHandler(
            new Error("x"),
            invocationOf(asJobClass(AuditedJob), createTestServiceContainer()),
            false
        );

        expect(resolution).toEqual({ outcome: null, reported: true });
        expect((await queueRecords()).map((record) => record.message)).toEqual(["receipt failure audited"]);
    });

    test("a handler that suppresses its report writes nothing and still counts as the report, so no later layer writes one", async () =>
    {
        class QuietHandler extends JobExceptionHandler
        {
            public override report(): ExceptionReport
            {
                return ExceptionReport.suppress();
            }
        }

        class QuietJob extends Job
        {
            public static override readonly exceptionHandler = QuietHandler;

            public async handle(): Promise<void>
            {
                // Not run by this case.
            }
        }

        const resolution = await new JobActionInvoker().runPerJobExceptionHandler(
            new Error("x"),
            invocationOf(asJobClass(QuietJob), createTestServiceContainer()),
            false
        );

        expect(resolution).toEqual({ outcome: null, reported: true });
        expect(await queueRecords()).toEqual([]);
    });

    test("a subclass inherits its base's handler through static inheritance", async () =>
    {
        class DroppingHandler extends JobExceptionHandler
        {
            public override report(): ExceptionReport
            {
                return ExceptionReport.suppress();
            }

            public override async render(): Promise<JobOutcome | null>
            {
                return JobOutcome.drop();
            }
        }

        class BaseReceiptJob extends Job
        {
            public static override readonly exceptionHandler = DroppingHandler;

            public async handle(): Promise<void>
            {
                // Not run by this case.
            }
        }

        class DerivedReceiptJob extends BaseReceiptJob {}

        const resolution = await new JobActionInvoker().runPerJobExceptionHandler(
            new Error("x"),
            invocationOf(asJobClass(DerivedReceiptJob), createTestServiceContainer()),
            false
        );

        expect(resolution.outcome?.kind).toBe("drop");
    });

    test("the handler is resolved through the attempt's store", async () =>
    {
        const instancesThatRan: unknown[] = [];

        class ScopedHandler extends JobExceptionHandler
        {
            public override report(): ExceptionReport
            {
                instancesThatRan.push(this);

                return ExceptionReport.suppress();
            }
        }

        class ScopedJob extends Job
        {
            public static override readonly exceptionHandler = ScopedHandler;

            public async handle(): Promise<void>
            {
                // Not run by this case.
            }
        }

        const serviceContainer = createTestServiceContainer();

        serviceContainer.requestScoped(ScopedHandler, ScopedHandler);

        const store = serviceContainer.createRequestScopedInstanceStore();
        const attemptsHandler = await serviceContainer.resolve(ScopedHandler, store);

        await new JobActionInvoker().runPerJobExceptionHandler(
            new Error("x"),
            invocationOf(asJobClass(ScopedJob), serviceContainer, { store: store }),
            false
        );

        expect(instancesThatRan).toEqual([attemptsHandler]);
    });
});

describe("JobActionInvoker.runPerJobExceptionHandler — a handler that crashes never replaces the failure", () =>
{
    function jobHandledBy(handler: JobExceptionHandlerConstructor): JobClass
    {
        class CrashHandledJob extends Job
        {
            public static override readonly exceptionHandler = handler;

            public async handle(): Promise<void>
            {
                // Not run by these cases.
            }
        }

        return asJobClass(CrashHandledJob);
    }

    async function crashEntries(): Promise<readonly LogRecord[]>
    {
        return (await queueRecords()).filter((record) => record.message === CRASH_MESSAGE);
    }

    test("a handler the container cannot build is logged as a crash, and the failure goes on unreported, for the next layer to report", async () =>
    {
        class UnwirableHandler extends JobExceptionHandler
        {
            public constructor(public readonly ledger: unknown)
            {
                super();
            }
        }

        const serviceContainer = createTestServiceContainerWith({
            classMetadataEntries: [
                createTestClassMetadata({
                    className: "UnwirableHandler",
                    constructorParameters: [createTestParameterMetadata({ name: "ledger", declaredTypeName: "LedgerInterface" })],
                }),
            ],
        });

        const resolution = await new JobActionInvoker().runPerJobExceptionHandler(
            new Error("mailer unreachable"),
            invocationOf(jobHandledBy(UnwirableHandler), serviceContainer),
            false
        );

        expect(resolution).toEqual({ outcome: null, reported: false });

        const [crashEntry] = await crashEntries();

        expect(crashEntry?.level).toBe(LogLevel.ERROR);
        expect(crashEntry?.context).toMatchObject({ job: JOB_NAME, jobId: "019a7c1e-0000-7000-8000-000000000001" });
        expect(String(Reflect.get(crashEntry?.context ?? {}, "handlerCrash"))).toContain("Cannot resolve parameter 'ledger: LedgerInterface'");
        expect(await queueRecords()).toHaveLength(1);
    });

    test("a report() that throws is logged as a crash, and the failure goes on unreported", async () =>
    {
        class BrokenReportHandler extends JobExceptionHandler
        {
            public override report(): ExceptionReport
            {
                throw new Error("report broke");
            }

            public override async render(): Promise<JobOutcome | null>
            {
                return JobOutcome.fail();
            }
        }

        const resolution = await new JobActionInvoker().runPerJobExceptionHandler(
            new Error("mailer unreachable"),
            invocationOf(jobHandledBy(BrokenReportHandler), createTestServiceContainer()),
            false
        );

        // The crash ended the handler before render() could claim the decision.
        expect(resolution).toEqual({ outcome: null, reported: false });

        const [crashEntry] = await crashEntries();

        expect(crashEntry?.context).toMatchObject({ handlerCrash: "report broke" });
        expect(typeof Reflect.get(crashEntry?.context ?? {}, "handlerStack")).toBe("string");
        expect(await queueRecords()).toHaveLength(1);
    });

    test("a render() that throws, after report() wrote the failure's entry, is logged as a crash and the failure stays marked reported", async () =>
    {
        class BrokenRenderHandler extends JobExceptionHandler
        {
            public override report(): ExceptionReport
            {
                return ExceptionReport.error("receipt failed");
            }

            public override async render(): Promise<JobOutcome | null>
            {
                throw new Error("render broke");
            }
        }

        const resolution = await new JobActionInvoker().runPerJobExceptionHandler(
            new Error("mailer unreachable"),
            invocationOf(jobHandledBy(BrokenRenderHandler), createTestServiceContainer()),
            false
        );

        expect(resolution).toEqual({ outcome: null, reported: true });
        expect((await queueRecords()).map((record) => record.message)).toEqual(["receipt failed", CRASH_MESSAGE]);
    });

    test("a render() asking for a retry after a month throws InvalidJobOutcomeError, a crash, so the next layer decides", async () =>
    {
        // Regression: a calendar-length retry wait reached the release and
        // threw UnsupportedDurationUnitError there, ending the worker.
        class MonthlyRetryHandler extends JobExceptionHandler
        {
            public override report(): ExceptionReport
            {
                return ExceptionReport.suppress();
            }

            public override async render(): Promise<JobOutcome | null>
            {
                return JobOutcome.retry(Duration.ofMonths(1));
            }
        }

        const resolution = await new JobActionInvoker().runPerJobExceptionHandler(
            new Error("mailer unreachable"),
            invocationOf(jobHandledBy(MonthlyRetryHandler), createTestServiceContainer()),
            false
        );

        expect(resolution).toEqual({ outcome: null, reported: true });

        const [crashEntry] = await crashEntries();

        expect(crashEntry?.context).toMatchObject({
            handlerCrash: "Invalid job outcome: a retry's wait must have a fixed length, so not months or years.",
        });
    });

    test("a crash that is not an Error is logged by its text, with no stack", async () =>
    {
        class ThrowsTextHandler extends JobExceptionHandler
        {
            public override report(): ExceptionReport
            {
                return ExceptionReport.suppress();
            }

            public override async render(): Promise<JobOutcome | null>
            {
                throw "render broke";
            }
        }

        await new JobActionInvoker().runPerJobExceptionHandler(
            new Error("mailer unreachable"),
            invocationOf(jobHandledBy(ThrowsTextHandler), createTestServiceContainer()),
            false
        );

        const [crashEntry] = await crashEntries();

        expect(Reflect.get(crashEntry?.context ?? {}, "handlerCrash")).toBe("render broke");
        expect(Reflect.get(crashEntry?.context ?? {}, "handlerStack")).toBeUndefined();
    });
});
