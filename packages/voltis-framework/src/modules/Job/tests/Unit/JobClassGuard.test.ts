import { describe, expect, test } from "bun:test";

import { Job } from "#voltis/modules/Application/Job";
import { Listener } from "#voltis/modules/Application/Listener";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { InvalidJobClassError } from "#voltis/modules/Job/Errors/InvalidJobClassError";
import { JobClassGuard } from "#voltis/modules/Job/JobClassGuard";
import { JobProtocol } from "#voltis/modules/Job/JobProtocol";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * `JobClassGuard.requireRunnable()` is what the queue asks before it
 * queues a class and what a worker asks before it runs the class a row
 * names: the class must carry the job brand, and must not be bound as a
 * singleton or request-scoped, since each attempt keeps its payload and
 * context on an instance of its own. It builds nothing, so it is safe
 * to ask at the push, in the caller's request.
 */

/**
 * The name the caller passes, which the push and the worker read from
 * container metadata or a row's key. It differs from the class's own
 * identifier here on purpose: the refusal must name what the caller
 * passed, never `.name`, which a minifier rewrites.
 */
const JOB_NAME = "SendReceiptJob";

class ReceiptJob extends Job<{ readonly orderId: string }>
{
    public async handle(): Promise<void>
    {
        // Never run: the guard only judges the class.
    }
}

class DerivedReceiptJob extends ReceiptJob {}

class AuditListener extends Listener
{
    public async handle(): Promise<void>
    {
        // Never run.
    }
}

class PlainService {}

function asToken(jobClass: typeof ReceiptJob): ServiceConstructor<ReceiptJob>
{
    return jobClass as unknown as ServiceConstructor<ReceiptJob>;
}

function refusalOf(serviceContainer: ServiceContainer, candidate: unknown): InvalidJobClassError
{
    return FailureCapture.thrown(() => JobClassGuard.requireRunnable(serviceContainer, candidate, JOB_NAME), InvalidJobClassError);
}

function expectNotAJob(serviceContainer: ServiceContainer, candidate: unknown): void
{
    const refusal = refusalOf(serviceContainer, candidate);

    expect(refusal.reason).toBe("not-a-job");
    expect(refusal.role).toBe("job");
    expect(refusal.className).toBe(JOB_NAME);
    expect(refusal.message).toContain("'SendReceiptJob' cannot run as a job: it does not extend Job.");
}

function expectNotTransient(serviceContainer: ServiceContainer, candidate: unknown): void
{
    const refusal = refusalOf(serviceContainer, candidate);

    expect(refusal.reason).toBe("not-transient");
    expect(refusal.role).toBe("job");
    expect(refusal.className).toBe(JOB_NAME);
    expect(refusal.message).toContain("it is bound as a singleton or request-scoped");
    expect(refusal.message).toContain("Remove the binding.");
}

/** A class carrying the job brand under the shared key, as a second bundle copy of the `Job` base gives it. */
function classFromAnotherBundleCopy(): unknown
{
    const ForeignCopyJob = class {};

    Reflect.defineProperty(ForeignCopyJob, Symbol.for("voltis.framework.JobProtocol.job"), { value: true });

    return ForeignCopyJob;
}

describe("JobClassGuard.requireRunnable — the job brand", () =>
{
    test("a job class passes and comes back as the same reference, so the caller goes on with the class it checked", () =>
    {
        const serviceContainer = createTestServiceContainer();

        expect(JobClassGuard.requireRunnable(serviceContainer, ReceiptJob, JOB_NAME)).toBe(ReceiptJob);
        expect(JobClassGuard.requireRunnable(serviceContainer, DerivedReceiptJob, JOB_NAME)).toBe(DerivedReceiptJob);
    });

    test("the brand is a Symbol.for key, so a job class from another copy of the framework bundle passes without instanceof", () =>
    {
        const serviceContainer = createTestServiceContainer();
        const foreignCopy = classFromAnotherBundleCopy();

        expect<symbol>(JobProtocol.JOB_BRAND).toBe(Symbol.for("voltis.framework.JobProtocol.job"));
        expect<unknown>(JobClassGuard.requireRunnable(serviceContainer, foreignCopy, JOB_NAME)).toBe(foreignCopy);
    });

    test("a class that does not extend Job is refused as not-a-job, naming the class as the caller named it", () =>
    {
        const serviceContainer = createTestServiceContainer();

        expectNotAJob(serviceContainer, PlainService);
    });

    test("a listener class, branded for the Events module, is refused as not-a-job: one brand never stands for another", () =>
    {
        const serviceContainer = createTestServiceContainer();

        expectNotAJob(serviceContainer, AuditListener);
    });

    test("an instance of a job is refused, since a key on a row names a class and the brand is a static", () =>
    {
        const serviceContainer = createTestServiceContainer();

        expectNotAJob(serviceContainer, new ReceiptJob());
    });

    test("an object carrying the brand is refused, since only a class can be built for an attempt", () =>
    {
        const serviceContainer = createTestServiceContainer();

        expectNotAJob(serviceContainer, { [JobProtocol.JOB_BRAND]: true });
    });

    test("a brand holding anything but true is refused — a truthy 1, the string 'true' or an object", () =>
    {
        const serviceContainer = createTestServiceContainer();

        for (const forgedBrand of [1, "true", {}])
        {
            const ForgedJob = class {};

            Reflect.defineProperty(ForgedJob, JobProtocol.JOB_BRAND, { value: forgedBrand });

            expectNotAJob(serviceContainer, ForgedJob);
        }
    });

    test("a subclass shadowing the inherited brand with false is refused, since the brand is read as the class carries it", () =>
    {
        const serviceContainer = createTestServiceContainer();

        class DisownedReceiptJob extends ReceiptJob {}

        Reflect.defineProperty(DisownedReceiptJob, JobProtocol.JOB_BRAND, { value: false });

        expectNotAJob(serviceContainer, DisownedReceiptJob);
    });

    test("null, undefined, a string, a number and a symbol are each refused as not-a-job, never a TypeError", () =>
    {
        const serviceContainer = createTestServiceContainer();

        for (const notAClass of [null, undefined, "modules/Orders/ReceiptJob.ts#ReceiptJob", 42, Symbol("job")])
        {
            expectNotAJob(serviceContainer, notAClass);
        }
    });
});

describe("JobClassGuard.requireRunnable — the registered lifetime", () =>
{
    test("a job class the container holds no registration for passes: it resolves through the dependency map, a fresh instance each time", () =>
    {
        const serviceContainer = createTestServiceContainer();

        expect(serviceContainer.findRegisteredLifetime(asToken(ReceiptJob))).toBeNull();
        expect(JobClassGuard.requireRunnable(serviceContainer, ReceiptJob, JOB_NAME)).toBe(ReceiptJob);
    });

    test("every transient registration passes: bind(), transient(), bindFactory() and a transient framework factory", () =>
    {
        const registrations: readonly ((serviceContainer: ServiceContainer) => void)[] = [
            (serviceContainer) => serviceContainer.bind(asToken(ReceiptJob), asToken(ReceiptJob)),
            (serviceContainer) => serviceContainer.transient(asToken(ReceiptJob), asToken(ReceiptJob)),
            (serviceContainer) => serviceContainer.bindFactory(asToken(ReceiptJob), () => new ReceiptJob()),
            (serviceContainer) => serviceContainer.registerFrameworkTransientFactory(
                asToken(ReceiptJob),
                () => new ReceiptJob(),
                "ReceiptJob"
            ),
        ];

        for (const register of registrations)
        {
            const serviceContainer = createTestServiceContainer();

            register(serviceContainer);

            expect(serviceContainer.findRegisteredLifetime(asToken(ReceiptJob))).toBe("transient");
            expect(JobClassGuard.requireRunnable(serviceContainer, ReceiptJob, JOB_NAME)).toBe(ReceiptJob);
        }
    });

    test("a job class bound as a singleton is refused as not-transient, however it was bound", () =>
    {
        const registrations: readonly ((serviceContainer: ServiceContainer) => void)[] = [
            (serviceContainer) => serviceContainer.singleton(asToken(ReceiptJob), asToken(ReceiptJob)),
            (serviceContainer) => serviceContainer.bindFactorySingleton(asToken(ReceiptJob), () => new ReceiptJob()),
            (serviceContainer) => serviceContainer.registerFrameworkSingletonFactory(
                asToken(ReceiptJob),
                () => new ReceiptJob(),
                "ReceiptJob"
            ),
            (serviceContainer) => serviceContainer.registerFrameworkSingleton(asToken(ReceiptJob), new ReceiptJob(), "ReceiptJob"),
        ];

        for (const register of registrations)
        {
            const serviceContainer = createTestServiceContainer();

            register(serviceContainer);

            expect(serviceContainer.findRegisteredLifetime(asToken(ReceiptJob))).toBe("singleton");
            expectNotTransient(serviceContainer, ReceiptJob);
        }
    });

    test("a job class bound as request-scoped is refused as not-transient, however it was bound", () =>
    {
        const registrations: readonly ((serviceContainer: ServiceContainer) => void)[] = [
            (serviceContainer) => serviceContainer.requestScoped(asToken(ReceiptJob), asToken(ReceiptJob)),
            (serviceContainer) => serviceContainer.bindFactoryRequestScoped(asToken(ReceiptJob), () => new ReceiptJob()),
            (serviceContainer) => serviceContainer.registerFrameworkRequestScopedFactory(
                asToken(ReceiptJob),
                () => new ReceiptJob(),
                "ReceiptJob"
            ),
        ];

        for (const register of registrations)
        {
            const serviceContainer = createTestServiceContainer();

            register(serviceContainer);

            expect(serviceContainer.findRegisteredLifetime(asToken(ReceiptJob))).toBe("request-scoped");
            expectNotTransient(serviceContainer, ReceiptJob);
        }
    });

    test("the brand is checked first: a class that is not a job, bound as a singleton, is refused as not-a-job", () =>
    {
        const serviceContainer = createTestServiceContainer();

        serviceContainer.singleton(PlainService, PlainService);

        expectNotAJob(serviceContainer, PlainService);
    });

    test("a subclass is judged by its own registration, since the container resolves it by its own identity", () =>
    {
        const serviceContainer = createTestServiceContainer();

        serviceContainer.singleton(asToken(ReceiptJob), asToken(ReceiptJob));

        expect(JobClassGuard.requireRunnable(serviceContainer, DerivedReceiptJob, JOB_NAME)).toBe(DerivedReceiptJob);
        expectNotTransient(serviceContainer, ReceiptJob);
    });

    test("the guard builds nothing: a factory registered for the class is never called, so asking at the push has no side effects", () =>
    {
        const serviceContainer = createTestServiceContainer();
        let factoryCalls = 0;

        serviceContainer.bindFactory(asToken(ReceiptJob), () =>
        {
            factoryCalls += 1;

            throw new Error("the guard must not build the job");
        });

        expect(JobClassGuard.requireRunnable(serviceContainer, ReceiptJob, JOB_NAME)).toBe(ReceiptJob);
        expect(factoryCalls).toBe(0);
    });
});
