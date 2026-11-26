import { describe, expect, test } from "bun:test";

import { Job } from "@voltis/modules/Application/Job";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { FrameworkJobRegistrationError } from "@voltis/modules/Job/Errors/FrameworkJobRegistrationError";
import { JobExceptionHandler } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandler";
import type { JobExceptionHandlerConstructor } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import { JobProtocol } from "@voltis/modules/Job/JobProtocol";
import type { JobClass } from "@voltis/modules/Job/Types/JobClass";
import type { FrameworkJobRegistrationReason } from "@voltis/modules/Job/Types/FrameworkJobRegistrationReason";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * The framework's own jobs are not scanned, so a worker cannot find one
 * again by a class key: the registry finds each by a string-literal key,
 * `voltis#<Name>`, which a minifier never touches and no scanned class
 * can have, since a class key begins with its file's path. A framework
 * module registers each job once, after giving it a transient framework
 * factory, and every mistake in that wiring fails the boot with a
 * message asking for a bug report, since only the framework registers
 * framework jobs.
 */

const REPORT_REQUEST = "Please report it to the Voltis maintainers, with this message.";

class PruneProbeJob extends Job
{
    public async handle(): Promise<void>
    {
        // Never run: the registry only records the class.
    }
}

class SweepProbeJob extends Job
{
    public async handle(): Promise<void>
    {
        // Never run.
    }
}

class DerivedPruneProbeJob extends PruneProbeJob {}

/** An exception handler a framework job names, which only a framework factory can build in a built app. */
class ProbeJobExceptionHandler extends JobExceptionHandler
{
    public static override readonly displayName: string = "ProbeJobExceptionHandler";
}

class HandledProbeJob extends Job
{
    public static override readonly exceptionHandler: JobExceptionHandlerConstructor = ProbeJobExceptionHandler;

    public async handle(): Promise<void>
    {
        // Never run: the registry only records the class.
    }
}

class NotAJob {}

function asToken(jobClass: JobClass): ServiceConstructor<Job<unknown>>
{
    return jobClass as unknown as ServiceConstructor<Job<unknown>>;
}

/** A container holding a transient framework factory for each job, as a framework module gives one before registering it. */
function containerWithTransientFactoriesFor(...jobClasses: readonly (readonly [JobClass, string])[]): ServiceContainer
{
    const serviceContainer = createTestServiceContainer();

    for (const [jobClass, typeName] of jobClasses)
    {
        serviceContainer.registerFrameworkTransientFactory(asToken(jobClass), () => new jobClass(), typeName);
    }

    return serviceContainer;
}

function refusalOf(work: () => unknown, reason: FrameworkJobRegistrationReason): FrameworkJobRegistrationError
{
    const refusal = FailureCapture.thrown(work, FrameworkJobRegistrationError);

    expect(refusal.reason).toBe(reason);
    expect(refusal.message.endsWith(REPORT_REQUEST)).toBe(true);

    return refusal;
}

describe("FrameworkJobRegistry — registering a framework job", () =>
{
    test("a job registers under voltis#<Name>, and is found again by that key and by its class", () =>
    {
        const serviceContainer = containerWithTransientFactoriesFor([PruneProbeJob, "PruneProbeJob"]);
        const registry = new FrameworkJobRegistry();

        const key = registry.register(serviceContainer, PruneProbeJob, "PruneProbeJob");

        expect(key).toBe("voltis#PruneProbeJob");
        expect(registry.findByKey("voltis#PruneProbeJob")).toBe(PruneProbeJob);
        expect(registry.keyOf(PruneProbeJob)).toBe("voltis#PruneProbeJob");
    });

    test("a worker reads the job's name back off its key, as it does off a class key, whatever a minifier did to the class", () =>
    {
        const serviceContainer = containerWithTransientFactoriesFor([PruneProbeJob, "PruneProbeJob"]);
        const key = new FrameworkJobRegistry().register(serviceContainer, PruneProbeJob, "PruneProbeJob");

        expect(JobProtocol.jobNameOf(key)).toBe("PruneProbeJob");
        expect(JobProtocol.jobNameOf("modules/Orders/Application/Jobs/SendReceiptJob.ts#SendReceiptJob")).toBe("SendReceiptJob");
    });

    test("several jobs register side by side, each under its own key", () =>
    {
        const serviceContainer = containerWithTransientFactoriesFor(
            [PruneProbeJob, "PruneProbeJob"],
            [SweepProbeJob, "SweepProbeJob"]
        );
        const registry = new FrameworkJobRegistry();

        registry.register(serviceContainer, PruneProbeJob, "PruneProbeJob");
        registry.register(serviceContainer, SweepProbeJob, "SweepProbeJob");

        expect(registry.findByKey("voltis#PruneProbeJob")).toBe(PruneProbeJob);
        expect(registry.findByKey("voltis#SweepProbeJob")).toBe(SweepProbeJob);
        expect(registry.keyOf(SweepProbeJob)).toBe("voltis#SweepProbeJob");
    });

    test("names at the edges of a plain identifier are accepted and read back whole: one letter, a leading underscore or dollar, a digit after the first", () =>
    {
        for (const edgeName of ["J", "_PruneJob", "$PruneJob", "Prune2Job"])
        {
            const serviceContainer = containerWithTransientFactoriesFor([PruneProbeJob, "PruneProbeJob"]);
            const key = new FrameworkJobRegistry().register(serviceContainer, PruneProbeJob, edgeName);

            expect(key).toBe(`voltis#${edgeName}`);
            expect(JobProtocol.jobNameOf(key)).toBe(edgeName);
        }
    });

    test("two registries share nothing, since one serves one boot", () =>
    {
        const serviceContainer = containerWithTransientFactoriesFor([PruneProbeJob, "PruneProbeJob"]);
        const firstBoot = new FrameworkJobRegistry();
        const secondBoot = new FrameworkJobRegistry();

        firstBoot.register(serviceContainer, PruneProbeJob, "PruneProbeJob");

        expect(secondBoot.findByKey("voltis#PruneProbeJob")).toBeNull();
        expect(secondBoot.keyOf(PruneProbeJob)).toBeNull();
        expect(secondBoot.register(serviceContainer, PruneProbeJob, "PruneProbeJob")).toBe("voltis#PruneProbeJob");
    });
});

describe("FrameworkJobRegistry — the refusals, each a bug in the framework's own wiring", () =>
{
    test("a class that does not extend Job is refused as not-a-job, even with a transient factory of its own", () =>
    {
        const serviceContainer = createTestServiceContainer();

        serviceContainer.registerFrameworkTransientFactory(NotAJob, () => new NotAJob(), "NotAJob");

        const refusal = refusalOf(
            () => new FrameworkJobRegistry().register(serviceContainer, NotAJob as unknown as JobClass, "NotAJob"),
            "not-a-job"
        );

        expect(refusal.jobName).toBe("NotAJob");
        expect(refusal.message).toContain("The framework job 'NotAJob' cannot be registered: its class does not extend Job.");
    });

    test("a name a worker could not read back as a class name is refused as invalid-name", () =>
    {
        // A key is `voltis#<Name>` and the name is read back after the
        // last '#', so a '#' would hand a worker the wrong name, and
        // anything but a plain ASCII identifier is refused outright.
        const invalidNames = [
            "",
            "has space",
            " LeadingSpace",
            "1LeadingDigit",
            "voltis#Nested",
            "modules/Queue/Prune.ts#Prune",
            "Prune.Job",
            "Prune-Job",
            "TrailingNewline\n",
            "Nul\x00Name",
            "\uD800LoneSurrogate",
            "Emoji\u{1F600}",
            "Combininǵ",
        ];

        for (const invalidName of invalidNames)
        {
            const serviceContainer = containerWithTransientFactoriesFor([PruneProbeJob, "PruneProbeJob"]);
            const registry = new FrameworkJobRegistry();

            const refusal = refusalOf(() => registry.register(serviceContainer, PruneProbeJob, invalidName), "invalid-name");

            expect(refusal.message).toContain("its name must be a plain class name");
            expect(registry.keyOf(PruneProbeJob)).toBeNull();
        }
    });

    test("a second job under a name already taken is refused as duplicate-name, and the first stays registered", () =>
    {
        const serviceContainer = containerWithTransientFactoriesFor(
            [PruneProbeJob, "PruneProbeJob"],
            [SweepProbeJob, "SweepProbeJob"]
        );
        const registry = new FrameworkJobRegistry();

        registry.register(serviceContainer, PruneProbeJob, "PruneProbeJob");

        const refusal = refusalOf(() => registry.register(serviceContainer, SweepProbeJob, "PruneProbeJob"), "duplicate-name");

        expect(refusal.message).toContain("another framework job is already registered under that name.");
        expect(registry.findByKey("voltis#PruneProbeJob")).toBe(PruneProbeJob);
        expect(registry.keyOf(SweepProbeJob)).toBeNull();

        // The same job registered twice under its own name is a taken name too.
        refusalOf(() => registry.register(serviceContainer, PruneProbeJob, "PruneProbeJob"), "duplicate-name");
    });

    test("the same class under a second name is refused as duplicate-class, and the second name stays free", () =>
    {
        const serviceContainer = containerWithTransientFactoriesFor([PruneProbeJob, "PruneProbeJob"]);
        const registry = new FrameworkJobRegistry();

        registry.register(serviceContainer, PruneProbeJob, "PruneProbeJob");

        const refusal = refusalOf(() => registry.register(serviceContainer, PruneProbeJob, "AnotherName"), "duplicate-class");

        expect(refusal.message).toContain("its class is already registered.");
        expect(registry.findByKey("voltis#AnotherName")).toBeNull();
        expect(registry.keyOf(PruneProbeJob)).toBe("voltis#PruneProbeJob");
    });

    test("a job with no registration on the container is refused as no-transient-factory, so a forgotten factory fails the boot", () =>
    {
        const registry = new FrameworkJobRegistry();

        const refusal = refusalOf(
            () => registry.register(createTestServiceContainer(), PruneProbeJob, "PruneProbeJob"),
            "no-transient-factory"
        );

        expect(refusal.message).toContain("Register one with registerFrameworkTransientFactory() first");
    });

    test("a job whose framework factory is a singleton or request-scoped one is refused as no-transient-factory, since each attempt needs a fresh instance", () =>
    {
        const registrations: readonly ((serviceContainer: ServiceContainer) => void)[] = [
            (serviceContainer) => serviceContainer.registerFrameworkSingletonFactory(
                asToken(PruneProbeJob),
                () => new PruneProbeJob(),
                "PruneProbeJob"
            ),
            (serviceContainer) => serviceContainer.registerFrameworkRequestScopedFactory(
                asToken(PruneProbeJob),
                () => new PruneProbeJob(),
                "PruneProbeJob"
            ),
            (serviceContainer) => serviceContainer.registerFrameworkSingleton(
                asToken(PruneProbeJob),
                new PruneProbeJob(),
                "PruneProbeJob"
            ),
        ];

        for (const register of registrations)
        {
            const serviceContainer = createTestServiceContainer();

            register(serviceContainer);

            refusalOf(() => new FrameworkJobRegistry().register(serviceContainer, PruneProbeJob, "PruneProbeJob"), "no-transient-factory");
        }
    });

    test("a job bound transient by a userland binding, with no framework factory, is refused as no-transient-factory", () =>
    {
        // Regression: the check asked for any transient registration, so a
        // userland binding stood in for the framework's own factory, the
        // one thing that can build an unscanned framework class.
        const registrations: readonly ((serviceContainer: ServiceContainer) => void)[] = [
            (serviceContainer) => serviceContainer.bind(asToken(PruneProbeJob), asToken(PruneProbeJob)),
            (serviceContainer) => serviceContainer.transient(asToken(PruneProbeJob), asToken(PruneProbeJob)),
            (serviceContainer) => serviceContainer.bindFactory(asToken(PruneProbeJob), () => new PruneProbeJob()),
        ];

        for (const register of registrations)
        {
            const serviceContainer = createTestServiceContainer();

            register(serviceContainer);

            refusalOf(() => new FrameworkJobRegistry().register(serviceContainer, PruneProbeJob, "PruneProbeJob"), "no-transient-factory");
        }
    });

    test("a job whose class names an exception handler with no framework factory is refused as exception-handler-not-registered, since a built app could not build the handler", () =>
    {
        const serviceContainer = containerWithTransientFactoriesFor([HandledProbeJob, "HandledProbeJob"]);
        const registry = new FrameworkJobRegistry();

        const refusal = refusalOf(
            () => registry.register(serviceContainer, HandledProbeJob, "HandledProbeJob"),
            "exception-handler-not-registered"
        );

        expect(refusal.jobName).toBe("HandledProbeJob");
        expect(refusal.message).toContain("the exception handler its class names has no framework factory on the container.");
        expect(registry.findByKey("voltis#HandledProbeJob")).toBeNull();
        expect(registry.keyOf(HandledProbeJob)).toBeNull();
    });

    test("a userland binding of the handler does not stand in for its framework factory", () =>
    {
        const serviceContainer = containerWithTransientFactoriesFor([HandledProbeJob, "HandledProbeJob"]);

        serviceContainer.bindFactory(ProbeJobExceptionHandler, () => new ProbeJobExceptionHandler());

        refusalOf(
            () => new FrameworkJobRegistry().register(serviceContainer, HandledProbeJob, "HandledProbeJob"),
            "exception-handler-not-registered"
        );
    });

    test("once the handler has a framework factory of any lifetime, the job registers, and a job that names no handler needs none", () =>
    {
        const registrations: readonly ((serviceContainer: ServiceContainer) => void)[] = [
            (serviceContainer) => serviceContainer.registerFrameworkTransientFactory(
                ProbeJobExceptionHandler,
                () => new ProbeJobExceptionHandler(),
                "ProbeJobExceptionHandler"
            ),
            (serviceContainer) => serviceContainer.registerFrameworkSingletonFactory(
                ProbeJobExceptionHandler,
                () => new ProbeJobExceptionHandler(),
                "ProbeJobExceptionHandler"
            ),
        ];

        for (const registerHandler of registrations)
        {
            const serviceContainer = containerWithTransientFactoriesFor(
                [HandledProbeJob, "HandledProbeJob"],
                [PruneProbeJob, "PruneProbeJob"]
            );
            const registry = new FrameworkJobRegistry();

            registerHandler(serviceContainer);

            expect(registry.register(serviceContainer, HandledProbeJob, "HandledProbeJob")).toBe("voltis#HandledProbeJob");
            expect(registry.register(serviceContainer, PruneProbeJob, "PruneProbeJob")).toBe("voltis#PruneProbeJob");
        }
    });

    test("the job's own factory is judged before its handler's: a job with neither is refused as no-transient-factory", () =>
    {
        refusalOf(
            () => new FrameworkJobRegistry().register(createTestServiceContainer(), HandledProbeJob, "HandledProbeJob"),
            "no-transient-factory"
        );
    });

    test("a refused registration leaves nothing behind, so the same job registers cleanly once its factory is given", () =>
    {
        const serviceContainer = createTestServiceContainer();
        const registry = new FrameworkJobRegistry();

        refusalOf(() => registry.register(serviceContainer, PruneProbeJob, "PruneProbeJob"), "no-transient-factory");

        expect(registry.findByKey("voltis#PruneProbeJob")).toBeNull();
        expect(registry.keyOf(PruneProbeJob)).toBeNull();

        serviceContainer.registerFrameworkTransientFactory(asToken(PruneProbeJob), () => new PruneProbeJob(), "PruneProbeJob");

        expect(registry.register(serviceContainer, PruneProbeJob, "PruneProbeJob")).toBe("voltis#PruneProbeJob");
    });

    test("the checks run in a fixed order: the brand before the name, the name before a duplicate, a duplicate before the factory", () =>
    {
        const serviceContainer = containerWithTransientFactoriesFor([PruneProbeJob, "PruneProbeJob"]);
        const registry = new FrameworkJobRegistry();

        registry.register(serviceContainer, PruneProbeJob, "PruneProbeJob");

        // Not a job, and badly named: the brand decides.
        refusalOf(() => registry.register(serviceContainer, NotAJob as unknown as JobClass, "has space"), "not-a-job");

        // Badly named, with no factory: the name decides.
        refusalOf(() => registry.register(createTestServiceContainer(), SweepProbeJob, "has space"), "invalid-name");

        // A taken name, for a class with no factory: the duplicate decides.
        refusalOf(() => registry.register(createTestServiceContainer(), SweepProbeJob, "PruneProbeJob"), "duplicate-name");
    });
});

describe("FrameworkJobRegistry — lookups", () =>
{
    test("a key nothing is registered under finds nothing, a class key and a differently cased prefix among them", () =>
    {
        const serviceContainer = containerWithTransientFactoriesFor([PruneProbeJob, "PruneProbeJob"]);
        const registry = new FrameworkJobRegistry();

        registry.register(serviceContainer, PruneProbeJob, "PruneProbeJob");

        for (const unknownKey of [
            "voltis#Nope",
            "PruneProbeJob",
            "Voltis#PruneProbeJob",
            "voltis#pruneprobejob",
            "voltis#PruneProbeJob ",
            "modules/Queue/FrameworkJobs/PruneProbeJob.ts#PruneProbeJob",
            "",
        ])
        {
            expect(registry.findByKey(unknownKey)).toBeNull();
        }
    });

    test("keys that are prototype names find nothing in an empty registry, and register as plain entries", () =>
    {
        // An object-backed registry would answer Object.prototype's
        // members here; the key comes from a row, so it must not.
        const emptyRegistry = new FrameworkJobRegistry();

        for (const prototypeKey of ["__proto__", "constructor", "toString", "hasOwnProperty", "voltis#__proto__"])
        {
            expect(emptyRegistry.findByKey(prototypeKey)).toBeNull();
        }

        const serviceContainer = containerWithTransientFactoriesFor([PruneProbeJob, "PruneProbeJob"]);
        const registry = new FrameworkJobRegistry();

        expect(registry.register(serviceContainer, PruneProbeJob, "__proto__")).toBe("voltis#__proto__");
        expect(registry.findByKey("voltis#__proto__")).toBe(PruneProbeJob);
        expect(registry.findByKey("__proto__")).toBeNull();
    });

    test("keyOf answers null for anything not registered: an unregistered job, a subclass of a registered one, and values that are not classes", () =>
    {
        const serviceContainer = containerWithTransientFactoriesFor([PruneProbeJob, "PruneProbeJob"]);
        const registry = new FrameworkJobRegistry();

        registry.register(serviceContainer, PruneProbeJob, "PruneProbeJob");

        for (const unregistered of [SweepProbeJob, DerivedPruneProbeJob, Object, null, undefined, "voltis#PruneProbeJob", new PruneProbeJob()])
        {
            expect(registry.keyOf(unregistered)).toBeNull();
        }
    });
});
