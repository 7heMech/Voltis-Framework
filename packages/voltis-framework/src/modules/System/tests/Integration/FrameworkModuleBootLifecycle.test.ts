import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { ConfigRepository } from "#voltis/modules/Config/ConfigRepository";
import { Application } from "#voltis/modules/System/Application";
import { FrameworkModule } from "#voltis/modules/System/FrameworkModule";
import { SystemKernel } from "#voltis/modules/System/SystemKernel";
import { CorsRequestProcessor } from "#voltis/modules/Http/Cors/CorsRequestProcessor";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { resetCompiledArtefactsForTesting } from "#voltis/modules/System/CompiledArtefacts";
import { FixtureComposer } from "#voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";

/**
 * Verifies the FrameworkModule side of the SystemKernel boot lifecycle: that
 * each framework module's `register()` and `boot()` hooks fire exactly once, in
 * the documented order, and that the framework-vs-userland boundary is honoured
 * — every framework module registers before any userland module does.
 *
 * The lifecycle contract under test (see `FrameworkModule`'s JSDoc and
 * `SystemKernel.boot()`):
 *
 *   1. Framework singletons are registered.
 *   2. Every framework module's `register()` runs — the first full pass.
 *   3. Userland modules are discovered and their `config()` contributions
 *      collected.
 *   4. Every framework module's `boot()` runs — the second full pass, after
 *      every config source has merged.
 *   5. Only then do userland modules `register()` and `boot()`.
 *
 * So across the framework module set the kernel runs TWO FULL PASSES, never an
 * interleaved register-A → boot-A → register-B. The framework `boot()` pass
 * therefore runs after ALL framework-module `register()` calls, but BEFORE any
 * userland `register()`.
 *
 * Scope: this file covers the framework-module hooks and the framework-vs-
 * userland register ordering only. The userland-observable ordering of a
 * userland module's own config()/register()/boot() is covered separately at the
 * feature tier and is not duplicated here.
 *
 * Fixture: the System `app` fixture boots a single userland module (`HelloModule`)
 * whose `register()` binds `"HelloService"`. That binding is the observable
 * marker for "userland register has run": absent during the framework passes,
 * present once boot completes. Each case boots a copy of the fixture of its
 * own.
 */

const composer = new FixtureComposer({
    fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
    temporaryDirectoryPrefix: "voltis-system-framework-module-boot-",
});

// The copy of the System `app` fixture the running case uses, composed
// for that case alone: a boot writes under the app's storage/ folder, and
// other test files, running at the same time, copy the committed fixture.
let fixtureAppBasePath: string;

const USERLAND_REGISTER_MARKER = "HelloService";

type LifecycleEvent = {
    readonly moduleLabel: string;
    readonly hook: "register" | "boot";
    readonly userlandRegisterMarkerPresent: boolean;
};

// A framework module that records each hook invocation — which hook fired, on
// which labelled module, and whether the userland register marker was already
// in the container at that moment. The marker check is what pins the
// framework-vs-userland ordering: it must be false throughout both framework
// passes and only become true once userland register runs afterwards.
class RecordingFrameworkModule extends FrameworkModule
{
    public constructor(
        private readonly moduleLabel: string,
        private readonly recordedEvents: LifecycleEvent[]
    )
    {
        super();
    }

    public register(container: ServiceContainer): void
    {
        this.recordedEvents.push({
            moduleLabel: this.moduleLabel,
            hook: "register",
            userlandRegisterMarkerPresent: container.has(USERLAND_REGISTER_MARKER),
        });
    }

    public override boot(container: ServiceContainer): void
    {
        this.recordedEvents.push({
            moduleLabel: this.moduleLabel,
            hook: "boot",
            userlandRegisterMarkerPresent: container.has(USERLAND_REGISTER_MARKER),
        });
    }
}

function createKernelWithFrameworkModules(frameworkModules: readonly FrameworkModule[]): SystemKernel
{
    const application = new Application({ basePath: fixtureAppBasePath });

    return new SystemKernel({
        basePath: fixtureAppBasePath,
        application: application,
        configRepository: new ConfigRepository(),
        router: new Router(),
        middlewareGlobalRegistry: new MiddlewareGlobalRegistry(),
        corsRequestProcessor: new CorsRequestProcessor(),
        hostname: "127.0.0.1",
        port: 0,
        frameworkModules: frameworkModules,
    });
}

function eventsForModule(events: readonly LifecycleEvent[], moduleLabel: string): readonly LifecycleEvent[]
{
    return events.filter((event) => event.moduleLabel === moduleLabel);
}

function indexOfHook(events: readonly LifecycleEvent[], moduleLabel: string, hook: "register" | "boot"): number
{
    return events.findIndex((event) => event.moduleLabel === moduleLabel && event.hook === hook);
}

describe("FrameworkModule boot lifecycle through SystemKernel", () => {
    beforeEach(async () => {
        fixtureAppBasePath = await composer.compose("app");
    });

    afterEach(async () => {
        await FixtureComposer.removeAll();
        resetCompiledArtefactsForTesting();
    });

    describe("each hook fires exactly once, register before boot", () => {
        test("a single framework module sees register() and boot() each invoked exactly once", async () => {
            const recordedEvents: LifecycleEvent[] = [];
            const kernel = createKernelWithFrameworkModules([
                new RecordingFrameworkModule("solo", recordedEvents),
            ]);

            await kernel.boot();

            const soloEvents = eventsForModule(recordedEvents, "solo");
            const registerCalls = soloEvents.filter((event) => event.hook === "register");
            const bootCalls = soloEvents.filter((event) => event.hook === "boot");

            expect(registerCalls).toHaveLength(1);
            expect(bootCalls).toHaveLength(1);
        });

        test("a framework module's register() runs strictly before its own boot()", async () => {
            const recordedEvents: LifecycleEvent[] = [];
            const kernel = createKernelWithFrameworkModules([
                new RecordingFrameworkModule("solo", recordedEvents),
            ]);

            await kernel.boot();

            const registerIndex = indexOfHook(recordedEvents, "solo", "register");
            const bootIndex = indexOfHook(recordedEvents, "solo", "boot");

            expect(registerIndex).toBeGreaterThanOrEqual(0);
            expect(bootIndex).toBeGreaterThan(registerIndex);
        });
    });

    describe("two full passes across the framework module set", () => {
        test("every framework module registers before any framework module boots — never an interleaved register-A → boot-A → register-B", async () => {
            // The boundary case the two-full-passes contract exists to protect:
            // module Beta's boot() may rely on Alpha having already registered,
            // regardless of array position. Recording two modules and asserting
            // both registers precede both boots is what pins that guarantee — an
            // interleaved (per-module) lifecycle would fail this.
            const recordedEvents: LifecycleEvent[] = [];
            const kernel = createKernelWithFrameworkModules([
                new RecordingFrameworkModule("alpha", recordedEvents),
                new RecordingFrameworkModule("beta", recordedEvents),
            ]);

            await kernel.boot();

            const hookSequence = recordedEvents.map((event) => `${event.moduleLabel}.${event.hook}`);

            expect(hookSequence).toEqual([
                "alpha.register",
                "beta.register",
                "alpha.boot",
                "beta.boot",
            ]);
        });

        test("the framework boot() pass runs after ALL framework-module register() calls", async () => {
            const recordedEvents: LifecycleEvent[] = [];
            const kernel = createKernelWithFrameworkModules([
                new RecordingFrameworkModule("alpha", recordedEvents),
                new RecordingFrameworkModule("beta", recordedEvents),
            ]);

            await kernel.boot();

            const lastRegisterIndex = recordedEvents.reduce(
                (latest, event, index) => (event.hook === "register" ? index : latest),
                -1
            );
            const firstBootIndex = recordedEvents.findIndex((event) => event.hook === "boot");

            expect(lastRegisterIndex).toBeGreaterThanOrEqual(0);
            expect(firstBootIndex).toBeGreaterThan(lastRegisterIndex);
        });
    });

    describe("framework-vs-userland register ordering", () => {
        test("a framework module's register() runs before the userland module's register() — the userland binding is absent during the framework register pass", async () => {
            // HelloModule.register() binds "HelloService". If a framework
            // module's register() saw that binding already present, userland
            // would have registered first — the wrong order. Pinning its absence
            // during the framework register pass is the path-unique signal that
            // the framework pass came first.
            const recordedEvents: LifecycleEvent[] = [];
            const kernel = createKernelWithFrameworkModules([
                new RecordingFrameworkModule("solo", recordedEvents),
            ]);

            await kernel.boot();

            const registerEvent = recordedEvents.find(
                (event) => event.moduleLabel === "solo" && event.hook === "register"
            );

            expect(registerEvent?.userlandRegisterMarkerPresent).toBe(false);
            // And the userland module did eventually register — proof the marker
            // is a real signal, not one that is simply never set.
            expect(kernel.container.has(USERLAND_REGISTER_MARKER)).toBe(true);
        });

        test("the framework boot() pass still precedes userland register — the userland binding is absent during framework boot too", async () => {
            // SystemKernel boots framework modules (the second framework pass)
            // before userland modules register, so the userland marker is still
            // absent at framework-boot time. This pins the framework/userland
            // boundary: framework boot belongs to the framework passes, not after
            // userland wiring. The userland register/boot order itself is covered
            // at the feature tier and is deliberately out of scope here.
            const recordedEvents: LifecycleEvent[] = [];
            const kernel = createKernelWithFrameworkModules([
                new RecordingFrameworkModule("solo", recordedEvents),
            ]);

            await kernel.boot();

            const bootEvent = recordedEvents.find(
                (event) => event.moduleLabel === "solo" && event.hook === "boot"
            );

            expect(bootEvent?.userlandRegisterMarkerPresent).toBe(false);
        });
    });
});
