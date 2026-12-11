import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { resolve as resolvePath } from "node:path";
import { rm } from "node:fs/promises";
import { Application } from "#voltis/modules/System/main";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { LifecycleModule } from "../fixtures/config-boot/application-boot-lifecycle-order/modules/Lifecycle/LifecycleModule";

const lifecycleFixtureName = "config-boot/application-boot-lifecycle-order";
const lifecycleFixturePath = FeatureTestHarness.fixturePath(lifecycleFixtureName);

const SCOPED_ENV_VAR_NAMES = ["APP_NAME", "APP_ENV", "APP_HOSTNAME", "APP_PORT"] as const;

// The userland-observable boot sequence is a public contract: for a single
// module, its config() contribution is merged into the tree before register()
// runs (so register() can read the contributed namespace), and register() runs
// before boot(). These tests boot the real framework against a fixture whose one
// module records the order of its own config(), register() and boot() calls into
// a module-static recorder, then assert that recorder.
//
// SCOPE: this asserts only the USERLAND module's own hook ordering. Framework
// module (FrameworkModule) hook ordering is a separate contract verified at the
// Integration tier and deliberately not touched here.
describe("Userland module boot-order sequence (feature)", () => {
    FeatureTestHarness.installIsolation({ envVars: SCOPED_ENV_VAR_NAMES });

    beforeEach(() => {
        // installIsolation resets framework globals, but the fixture's module
        // static lives in the fixture file (cached per path by Bun) and is not
        // a framework global — so it must be cleared explicitly between boots.
        LifecycleModule.reset();
    });

    afterEach(async () => {
        // The raw Application boots in this suite write a storage/ dir into the
        // committed fixture; remove it so the tree is left clean.
        await rm(resolvePath(lifecycleFixturePath, "storage"), { recursive: true, force: true });
    });

    test("config() runs, then register(), then boot() — in that exact order", async () => {
        const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

        try
        {
            const application = new Application({ basePath: lifecycleFixturePath });
            FeatureApp.adopt(application, lifecycleFixtureName);

            await application.boot();

            // The full ordered transcript of the module's lifecycle hooks. If a
            // regression ran register() before the config() merge, or boot()
            // before register(), this exact-array assertion fails — a looser
            // "contains" check would not catch a reorder.
            expect(LifecycleModule.hookSequence).toEqual(["config", "register", "boot"]);
        }
        finally
        {
            consoleLogSpy.mockRestore();
        }
    });

    test("register() sees the module's own config() contribution already merged into the tree", async () => {
        // The defining property of the config-before-register ordering: by the
        // time register() runs, the module can read back the namespace it
        // contributed from its own config() hook. If the merge happened after
        // register(), config('lifecycle.marker') would be undefined here.
        const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

        try
        {
            const application = new Application({ basePath: lifecycleFixturePath });
            FeatureApp.adopt(application, lifecycleFixtureName);

            await application.boot();

            const markerObservedDuringRegister: string | undefined =
                LifecycleModule.markerObservedDuringRegister;

            expect(markerObservedDuringRegister).toBe("from-config-hook");
        }
        finally
        {
            consoleLogSpy.mockRestore();
        }
    });

    test("register() also sees app-level config (from config/app.ts) already merged into the tree", async () => {
        // Pins that the merge-before-register guarantee covers the whole config
        // tree, not just the module's own contribution: app.name comes from
        // config/app.ts and must already be resolvable when register() runs.
        const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

        try
        {
            const application = new Application({ basePath: lifecycleFixturePath });
            FeatureApp.adopt(application, lifecycleFixtureName);

            await application.boot();

            const appNameObservedDuringRegister: string | undefined =
                LifecycleModule.appNameObservedDuringRegister;

            expect(appNameObservedDuringRegister).toBe("AppBootLifecycleOrderFixture");
        }
        finally
        {
            consoleLogSpy.mockRestore();
        }
    });

    test("each lifecycle hook runs exactly once for a single module — no double config(), register() or boot()", async () => {
        // A regression that collected config contributions twice, or re-ran
        // register() during validation, would surface as a repeated entry in
        // the sequence. Counting each hook pins the once-per-module contract.
        const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

        try
        {
            const application = new Application({ basePath: lifecycleFixturePath });
            FeatureApp.adopt(application, lifecycleFixtureName);

            await application.boot();

            const occurrencesOf = (hookName: string): number =>
                LifecycleModule.hookSequence.filter((entry) => entry === hookName).length;

            expect(occurrencesOf("config")).toBe(1);
            expect(occurrencesOf("register")).toBe(1);
            expect(occurrencesOf("boot")).toBe(1);
        }
        finally
        {
            consoleLogSpy.mockRestore();
        }
    });
});
