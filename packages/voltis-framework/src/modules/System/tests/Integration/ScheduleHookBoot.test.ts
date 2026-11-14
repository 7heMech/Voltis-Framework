import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import type { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { EventsFrameworkModule } from "@voltis/modules/Events/EventsFrameworkModule";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "@voltis/modules/Http/Routing/Router";
import type { QueueConfigShape } from "@voltis/modules/Queue/Config/QueueConfig";
import { ScheduleDefinitionError } from "@voltis/modules/Queue/Errors/ScheduleDefinitionError";
import { QueueFrameworkModule } from "@voltis/modules/Queue/QueueFrameworkModule";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { Application } from "@voltis/modules/System/Application";
import type { FrameworkModule } from "@voltis/modules/System/FrameworkModule";
import { SystemKernel } from "@voltis/modules/System/SystemKernel";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { installTestConfigRepository } from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { FixtureComposer } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { installCapturingLogger, recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * Where a module's `schedule()` hook runs in a boot: after every
 * module's `events()` hook and before the dependency graph is
 * validated, so a job a module schedules is a root of that check, and
 * before any module boots, so the schedule is fixed before any module's
 * code runs. The kernel opens the queue's one schedule registration,
 * runs every module's hook in it, and closes it.
 *
 * The app is the System fixture app with modules composed over it from
 * the schedule-boot-hook scenario: `Zeta` and `alpha` record what they
 * do and schedule a digest each, `Zeta` sorting before `alpha` by code
 * unit; `Reports` schedules a job whose dependency nothing binds;
 * `Hasty`'s hook is async; `Keeper` declares an entry from its `boot()`.
 * Each case composes only the modules it needs. Every reason a
 * definition is refused for is pinned on its own in
 * `Queue/tests/Integration/ScheduleDefinitionReasons.test.ts`.
 */

const FIXTURES_ROOT = fileURLToPath(new URL("../fixtures", import.meta.url));
const TRAIL_KEY = Symbol.for("voltis.test.ScheduleHookBoot.trail");

const composer = new FixtureComposer({ fixturesRootPath: FIXTURES_ROOT, temporaryDirectoryPrefix: "voltis-system-schedule-boot-" });

/** The files every composed scenario takes: the trail and the job the recording modules schedule. */
const SHARED_FILES = [
    "modules/Zeta/Application/BootTrail.ts",
    "modules/Zeta/Application/Jobs/SendDigestJob.ts",
];

const RECORDING_MODULE_FILES = [
    "modules/Zeta/ZetaModule.ts",
    "modules/alpha/alphaModule.ts",
];

const UNBOUND_JOB_FILES = [
    "modules/Reports/ReportsModule.ts",
    "modules/Reports/Application/Jobs/CompileReportJob.ts",
    "modules/Reports/Application/Contracts/ReportArchiveInterface.ts",
];

/** Every connection a sync worker cannot serve, beside one a worker can. */
const QUEUE_CONFIG: QueueConfigShape = {
    default: "sync",
    connections: {
        sync: { driver: "sync" },
        reports: { driver: "sync" },
    },
};

/** The same, with a database connection, which the framework's prune of finished jobs is scheduled on. */
const QUEUE_CONFIG_WITH_DATABASE: QueueConfigShape = {
    default: "sync",
    connections: {
        sync: { driver: "sync" },
        database: { driver: "database", connection: "primary" },
    },
};

let configRepository: ConfigRepository;
let logTransport: CapturingTransport;

/** An override file of the schedule-boot-hook scenario, by its path under `overrides/`. */
function overrideFile(relativePath: string): { readonly copyFrom: string }
{
    return { copyFrom: fileURLToPath(new URL(`../fixtures/schedule-boot-hook/overrides/${relativePath}`, import.meta.url)) };
}

/** The System fixture app with `relativePaths` composed over it, beside the shared files. */
async function composeApp(relativePaths: readonly string[]): Promise<string>
{
    return await composer.compose("app", Object.fromEntries(
        [...SHARED_FILES, ...relativePaths].map((relativePath) => [relativePath, overrideFile(relativePath)])
    ));
}

/**
 * A kernel over `basePath` with `frameworkModules`, reading the config
 * this case installed. The application is built first, since building
 * one binds a console logger, and the capturing logger is bound over it.
 */
function createKernel(basePath: string, frameworkModules: readonly FrameworkModule[]): SystemKernel
{
    const application = new Application({ basePath: basePath });

    logTransport = installCapturingLogger().transport;

    return new SystemKernel({
        basePath: basePath,
        application: application,
        configRepository: configRepository,
        router: new Router(),
        middlewareGlobalRegistry: new MiddlewareGlobalRegistry(),
        corsRequestProcessor: new CorsRequestProcessor(),
        hostname: "127.0.0.1",
        port: 0,
        frameworkModules: frameworkModules,
    });
}

/** The framework modules a boot with the queue needs: Events registers before Queue, as in every boot. */
function withQueue(): readonly FrameworkModule[]
{
    return [new EventsFrameworkModule(), new QueueFrameworkModule()];
}

/** Installs the config the framework modules read, with `queueTree` as `queue.*`. */
function installConfig(queueTree: QueueConfigShape): void
{
    configRepository.set("app", { environment: "local", timezone: "Europe/London" });
    configRepository.set("queue", queueTree);
}

/** What the composed modules recorded, in order. */
function recordedTrail(): readonly string[]
{
    return (Reflect.get(globalThis, TRAIL_KEY) as string[] | undefined) ?? [];
}

/** The info lines saying scheduled jobs are on a connection no worker serves. */
async function unservedScheduleLines(): Promise<readonly unknown[]>
{
    return (await recordsCapturedOnChannel(logTransport, "Queue"))
        .filter((record) => record.message.startsWith("Scheduled jobs are declared on a queue connection no worker serves"))
        .map((record) => ({ level: record.levelName, context: record.context }));
}

beforeEach(() =>
{
    Reflect.deleteProperty(globalThis, TRAIL_KEY);
    configRepository = installTestConfigRepository();
});

afterEach(async () =>
{
    Reflect.deleteProperty(globalThis, TRAIL_KEY);
    resetFrameworkGlobals();
    await FixtureComposer.removeAll();
});

describe("the schedule() hook's place in a kernel boot", () =>
{
    test("every module's events() hook runs, then every module's schedule() hook, then every module boots, each pass in discovery order", async () =>
    {
        installConfig(QUEUE_CONFIG);

        await createKernel(await composeApp(RECORDING_MODULE_FILES), withQueue()).boot();

        expect(recordedTrail()).toEqual([
            "Zeta:register",
            "alpha:register",
            "Zeta:events",
            "alpha:events",
            "Zeta:schedule",
            "alpha:schedule",
            "Zeta:boot",
            "alpha:boot",
        ]);
    });

    test("the entries the hooks declared are the booted queue's schedule, each read in app.timezone", async () =>
    {
        installConfig(QUEUE_CONFIG);

        const kernel = createKernel(await composeApp(RECORDING_MODULE_FILES), withQueue());

        await kernel.boot();

        const queues = await kernel.container.resolve(QueueManager);
        const declared = [...queues.scheduleEntriesFor("sync"), ...queues.scheduleEntriesFor("reports")]
            .map((entry) => [entry.declaredBy, entry.work.encodedPayload, entry.occurrences.expression, entry.occurrences.timeZone]);

        expect(declared).toEqual([
            ["modules/Zeta/ZetaModule.ts", { audience: "zeta" }, "0 9 * * *", "Europe/London"],
            ["modules/alpha/alphaModule.ts", { audience: "alpha" }, "0 * * * *", "Europe/London"],
        ]);
    });

    test("a job only a schedule names is a root of the boot's graph check: a dependency nothing binds fails the boot before any module boots", async () =>
    {
        installConfig(QUEUE_CONFIG);

        const failure = await FailureCapture.rejection(
            async () => await createKernel(await composeApp([...RECORDING_MODULE_FILES, ...UNBOUND_JOB_FILES]), withQueue()).boot()
        );

        expect(failure).not.toBeInstanceOf(ScheduleDefinitionError);
        expect((failure as Error).message).toContain("Class 'CompileReportJob'");
        expect((failure as Error).message).toContain("unresolvable constructor parameter 'archive: ReportArchiveInterface'");
        expect(recordedTrail()).toEqual(["Zeta:register", "alpha:register", "Zeta:events", "alpha:events", "Zeta:schedule", "alpha:schedule"]);
    });

    test("one of the framework's own scheduled jobs, built by its factory, is no root of the graph check, so the boot passes", async () =>
    {
        installConfig(QUEUE_CONFIG_WITH_DATABASE);

        const kernel = createKernel(await composeApp([]), withQueue());

        await kernel.boot();

        // The framework's prune of finished jobs is scheduled on the
        // database connection; were its class walked, the scan, which
        // never saw it, would fail the boot.
        const queues = await kernel.container.resolve(QueueManager);

        expect(queues.scheduleEntriesFor("database").map((entry) => [entry.work.kind, entry.work.classKey]))
            .toEqual([["framework", "voltis#PruneFinishedJobsJob"]]);
    });

    test("a hook that returns a promise fails the boot, naming its module, before any module boots", async () =>
    {
        installConfig(QUEUE_CONFIG);

        const refusal = await FailureCapture.rejection(
            async () => await createKernel(await composeApp([...RECORDING_MODULE_FILES, "modules/Hasty/HastyModule.ts"]), withQueue()).boot(),
            ScheduleDefinitionError
        );

        expect(refusal.reason).toBe("async-schedule-hook");
        expect(refusal.declaredBy).toBe("modules/Hasty/HastyModule.ts");
        // Hasty sorts first, so the modules after it never ran their hooks.
        expect(recordedTrail().filter((entry) => entry.endsWith(":schedule") || entry.endsWith(":boot"))).toEqual(["Hasty:schedule"]);
    });

    test("registration is closed once the step ends: a module declaring an entry from its boot() fails the boot, naming it", async () =>
    {
        installConfig(QUEUE_CONFIG);

        const refusal = await FailureCapture.rejection(
            async () => await createKernel(await composeApp(["modules/Keeper/KeeperModule.ts"]), withQueue()).boot(),
            ScheduleDefinitionError
        );

        expect(refusal.reason).toBe("registration-closed");
        expect(refusal.declaredBy).toBe("modules/Keeper/KeeperModule.ts");
        expect(recordedTrail()).toEqual(["Keeper:register", "Keeper:schedule", "Keeper:boot"]);
    });
});

describe("a schedule no worker can serve is reported once, at boot", () =>
{
    test("entries on connections without a worker log one info line on the Queue channel, naming every such connection", async () =>
    {
        installConfig(QUEUE_CONFIG);

        await createKernel(await composeApp(RECORDING_MODULE_FILES), withQueue()).boot();

        expect(await unservedScheduleLines()).toEqual([{ level: "INFO", context: { entries: 2, connections: ["sync", "reports"] } }]);
    });

    test("an app whose only entries are on a database connection logs no such line", async () =>
    {
        installConfig(QUEUE_CONFIG_WITH_DATABASE);

        await createKernel(await composeApp([]), withQueue()).boot();

        expect(await unservedScheduleLines()).toEqual([]);
    });
});

describe("a kernel booted without the Queue module", () =>
{
    test("refuses a module's entry, naming the module, rather than dropping it", async () =>
    {
        const refusal = await FailureCapture.rejection(
            async () => await createKernel(await composeApp(RECORDING_MODULE_FILES), [new EventsFrameworkModule()]).boot(),
            ScheduleDefinitionError
        );

        expect(refusal.reason).toBe("no-queue");
        expect(refusal.declaredBy).toBe("modules/Zeta/ZetaModule.ts");
        expect(recordedTrail().includes("Zeta:boot")).toBe(false);
    });

    test("boots an app whose modules schedule nothing", async () =>
    {
        const kernel = createKernel(await composer.compose("app"), [new EventsFrameworkModule()]);

        await kernel.boot();

        expect(kernel.container.has("HelloService")).toBe(true);
    });
});
