import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { ListenerRegistrationError } from "@voltis/modules/Events/Errors/ListenerRegistrationError";
import { Events } from "@voltis/modules/Events/Events";
import { EventsFrameworkModule } from "@voltis/modules/Events/EventsFrameworkModule";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { Application } from "@voltis/modules/System/Application";
import { FrameworkModule } from "@voltis/modules/System/FrameworkModule";
import { SystemKernel } from "@voltis/modules/System/SystemKernel";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FixtureComposer } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * Where a module's `events()` hook runs in a boot: after every module's
 * `register()` and before any `boot()`, in discovery order — so a
 * dispatch from any module's `boot()` reaches the listeners of every
 * module. A kernel booted without the Events module hands each hook a
 * registrar that refuses, so a module's listeners are never silently
 * dropped. The app is the System fixture app with two modules composed
 * over it, `Zeta` and `alpha`, which record what they do; `Zeta` sorts
 * before `alpha` by code unit.
 */

const FIXTURES_ROOT = fileURLToPath(new URL("../fixtures", import.meta.url));
const TRAIL_KEY = Symbol.for("voltis.test.KernelEventsHook.trail");

const composer = new FixtureComposer({ fixturesRootPath: FIXTURES_ROOT, temporaryDirectoryPrefix: "voltis-system-events-hook-" });

/** The paths, under the events-hook scenario's overrides, the composed app takes. */
const COMPOSED_FILES = [
    "modules/Zeta/ZetaModule.ts",
    "modules/Zeta/Application/BootTrail.ts",
    "modules/Zeta/Application/Events/BootProbeEvent.ts",
    "modules/alpha/alphaModule.ts",
];

/** An override file of the events-hook scenario, by its path under `overrides/`. */
function overrideFile(relativePath: string): { readonly copyFrom: string }
{
    return { copyFrom: fileURLToPath(new URL(`../fixtures/events-hook/overrides/${relativePath}`, import.meta.url)) };
}

/** The System fixture app with both recording modules composed over it. */
async function composeEventsHookApp(): Promise<string>
{
    return await composer.compose("app", Object.fromEntries(COMPOSED_FILES.map((relativePath) => [relativePath, overrideFile(relativePath)])));
}

/** The paths of the module that registers a listener whose dependency no module binds. */
const AUDITING_MODULE_FILES = [
    "modules/Auditing/AuditingModule.ts",
    "modules/Auditing/Application/Listeners/NotifyAuditors.ts",
    "modules/Auditing/Application/Contracts/AuditorDirectoryInterface.ts",
];

/**
 * The same app with a third module, `Auditing`, registering a listener
 * class whose dependency no module binds; it records nothing.
 */
async function composeUnboundListenerApp(): Promise<string>
{
    return await composer.compose("app", Object.fromEntries(
        [...COMPOSED_FILES, ...AUDITING_MODULE_FILES].map((relativePath) => [relativePath, overrideFile(relativePath)])
    ));
}

/**
 * A framework module that takes a framework event dispatcher in its
 * register(), as the Session module does, and records that it was given one.
 */
class DispatchingFrameworkModule extends FrameworkModule
{
    public static readonly displayName: string = "DispatchingFrameworkModule";

    public override register(_container: ServiceContainer): void
    {
        Events.current().connectFrameworkEvents();
        recordTrailEntry("framework module: given a framework event dispatcher");
    }

    public override boot(_container: ServiceContainer): void
    {
        // Nothing to boot: the module exists to take a dispatcher in register().
    }
}

/** Records `entry` on the trail the composed modules record on. */
function recordTrailEntry(entry: string): void
{
    const trail = (Reflect.get(globalThis, TRAIL_KEY) as string[] | undefined) ?? [];

    trail.push(entry);
    Reflect.set(globalThis, TRAIL_KEY, trail);
}

async function composeSeamApp(): Promise<string>
{
    return await composer.compose("app", Object.fromEntries(
        [...COMPOSED_FILES, "modules/Seam/SeamModule.ts"].map((relativePath) => [relativePath, overrideFile(relativePath)])
    ));
}

function createKernel(basePath: string, frameworkModules: readonly FrameworkModule[]): SystemKernel
{
    return new SystemKernel({
        basePath: basePath,
        application: new Application({ basePath: basePath }),
        configRepository: new ConfigRepository(),
        router: new Router(),
        middlewareGlobalRegistry: new MiddlewareGlobalRegistry(),
        corsRequestProcessor: new CorsRequestProcessor(),
        hostname: "127.0.0.1",
        port: 0,
        frameworkModules: frameworkModules,
    });
}

/** What the composed modules recorded, in order. */
function recordedTrail(): readonly string[]
{
    return (Reflect.get(globalThis, TRAIL_KEY) as string[] | undefined) ?? [];
}

describe("the events() hook in a kernel boot", () => {
    beforeEach(() =>
    {
        Reflect.deleteProperty(globalThis, TRAIL_KEY);
    });

    afterEach(async () =>
    {
        Reflect.deleteProperty(globalThis, TRAIL_KEY);
        resetFrameworkGlobals();
        await FixtureComposer.removeAll();
    });

    test("every module registers, then every module's events() hook runs, then every module boots — each pass in discovery order", async () => {
        await createKernel(await composeEventsHookApp(), [new EventsFrameworkModule()]).boot();

        expect(recordedTrail().filter((entry) => entry.includes(":"))).toEqual([
            "Zeta:register",
            "alpha:register",
            "Zeta:events",
            "alpha:events",
            "Zeta:boot",
            "alpha:boot",
        ]);
    });

    test("a dispatch from a module's boot() reaches every module's listeners, in the order the modules registered them", async () => {
        await createKernel(await composeEventsHookApp(), [new EventsFrameworkModule()]).boot();

        expect(recordedTrail().filter((entry) => entry.includes("heard"))).toEqual([
            "Zeta heard alpha's boot",
            "alpha heard alpha's boot",
        ]);
    });

    test("a kernel booted without the Events module refuses a module's registration, naming the module, rather than dropping its listeners", async () => {
        const refusal = await FailureCapture.rejection(
            async () => await createKernel(await composeEventsHookApp(), []).boot(),
            ListenerRegistrationError
        );

        expect(refusal.reason).toBe("no-event-dispatcher");
        expect(refusal.moduleLabel).toBe("modules/Zeta/ZetaModule.ts");
        expect(recordedTrail()).toEqual(["Zeta:register", "alpha:register", "Zeta:events"]);
    });

    test("a listener class with a dependency no module binds fails the boot's graph check, though nothing else names the listener, before any module boots", async () => {
        const failure = await FailureCapture.rejection(
            async () => await createKernel(await composeUnboundListenerApp(), [new EventsFrameworkModule()]).boot()
        );

        expect((failure as Error).message).toContain("Class 'NotifyAuditors'");
        expect((failure as Error).message).toContain("unresolvable constructor parameter 'auditors: AuditorDirectoryInterface'");
        expect(recordedTrail()).toEqual(["Zeta:register", "alpha:register", "Zeta:events", "alpha:events"]);
    });

    test("a kernel booted without the Events module boots an app whose modules register no listener", async () => {
        const basePath = await composer.compose("app");

        await createKernel(basePath, []).boot();

        expect(recordedTrail()).toEqual([]);
    });

    test("the framework event seam is open while framework modules register and closed before any application module loads: one asking for a dispatcher is refused as framework-events-closed", async () => {
        await createKernel(await composeSeamApp(), [new EventsFrameworkModule(), new DispatchingFrameworkModule()]).boot();

        expect(recordedTrail().filter((entry) => entry.includes("framework event dispatcher") || entry.startsWith("Seam:"))).toEqual([
            "framework module: given a framework event dispatcher",
            "Seam: refused as framework-events-closed",
        ]);
    });
});
