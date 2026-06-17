import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { resolve as resolvePath } from "node:path";
import { rm } from "node:fs/promises";
import { config } from "@voltis/modules/Config/Helpers/config";
import { app } from "@voltis/modules/System/Helpers/app";
import { Application } from "@voltis/modules/System/main";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

// Two committed fixtures with distinct hard-coded identities. They live at
// different absolute paths, so Bun caches each independently and each carries
// its own app.name default — the distinguishing value used to prove no state
// from one boot bleeds into the next.
const appAFixtureName = "config-boot/application-boot";
const appBFixtureName = "config-boot/application-boot-runtime";

const appAFixturePath = FeatureTestHarness.fixturePath(appAFixtureName);
const appBFixturePath = FeatureTestHarness.fixturePath(appBFixtureName);

const APP_A_NAME = "AppBootFixture";
const APP_B_NAME = "AppBootRuntimeFixture";

const SCOPED_ENV_VAR_NAMES = ["APP_NAME", "APP_ENV", "APP_HOSTNAME", "APP_PORT"] as const;

// installIsolation resets every framework global a boot mutates (config tree,
// logger, hash/encryption managers, clock, validation registries, the global
// Application, compiled artefacts) around each test. These tests pin the
// no-bleed property that guarantee provides: a value set by one boot leaves no
// trace once the next test boots a different app.
//
// Isolation here is SEQUENTIAL — one app is live at a time. Boot writes
// process-wide singletons (the global Application, config tree, logger,
// hash / encryption managers, clock), so two Applications booted concurrently
// would share those slots: the second boot overwrites them, and the global
// facades (app(), config(), Hash, Clock) would then observe the last-booted
// app regardless of which instance served the request. One app per process is
// the deliberate model, so there is no "two live apps coexist without clashing"
// property to assert here. Concurrent isolation belongs to the future
// multi-process worker model, where it comes from separate processes (hence
// separate globals) rather than two apps sharing one process — and is proven
// there by cross-process tests, not added to this file.
describe("Multi-boot isolation between successive Application boots (feature)", () => {
    FeatureTestHarness.installIsolation({ envVars: SCOPED_ENV_VAR_NAMES });

    afterEach(async () => {
        await rm(resolvePath(appAFixturePath, "storage"), { recursive: true, force: true });
        await rm(resolvePath(appBFixturePath, "storage"), { recursive: true, force: true });
    });

    test("after app A is booted and torn down within one test, the next assertion sees A's config tree and app() reset to a clean slate", async () => {
        // Drives the isolation lifecycle by hand inside a single test: boot A,
        // shut it down, run the same reset installIsolation runs between tests,
        // then assert the globals are clean. This proves the reset — not merely
        // luck or test ordering — is what clears state.
        const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

        try
        {
            const applicationA = new Application({ basePath: appAFixturePath });
            const featureAppA = FeatureApp.adopt(applicationA, appAFixtureName);

            await applicationA.boot();

            // While A is live its identity is observable through both accessors.
            expect(config.isBound()).toBe(true);
            expect(config<string>("app.name")).toBe(APP_A_NAME);
            expect(app()).toBe(applicationA);

            await featureAppA.shutdown();
            FeatureTestHarness.resetFrameworkGlobals();

            // Post-reset the config tree is unbound and app() throws — no trace
            // of A survives. config.isBound() is the non-throwing probe; app()
            // raising the pre-construction error is the path-unique signal that
            // the global Application slot was cleared, not just emptied of data.
            expect(config.isBound()).toBe(false);
            expect(() => app()).toThrow(/before an Application was constructed/);
        }
        finally
        {
            consoleLogSpy.mockRestore();
        }
    });

    test("booting app B after app A carries no trace of A — B's config tree and app() reflect only B", async () => {
        // This test relies on installIsolation's beforeEach having reset every
        // global after the previous test, so it begins from a clean slate and
        // its assertions about B are not contaminated by any earlier boot.
        const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

        try
        {
            const applicationB = new Application({ basePath: appBFixturePath });
            FeatureApp.adopt(applicationB, appBFixtureName);

            await applicationB.boot();

            // B sees only B's identity. If A's contributed config had leaked
            // through, app.name would still read APP_A_NAME — the inequality
            // assertion pins the no-bleed property, not just that some value is
            // present.
            expect(config<string>("app.name")).toBe(APP_B_NAME);
            expect(config<string>("app.name")).not.toBe(APP_A_NAME);
            expect(app()).toBe(applicationB);
        }
        finally
        {
            consoleLogSpy.mockRestore();
        }
    });

    test("A then B within one test: B's config tree replaces A's entirely — app.name is B's, never A's", async () => {
        // The end-to-end no-bleed assertion in a single test: boot A, observe
        // A's identity, tear A down and reset, boot B, observe B's identity.
        // The same global config() helper and app() accessor must report A's
        // values during A's lifetime and B's values during B's lifetime, with a
        // clean break in between — no merging, no carried-over namespace.
        const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

        try
        {
            const applicationA = new Application({ basePath: appAFixturePath });
            const featureAppA = FeatureApp.adopt(applicationA, appAFixtureName);

            await applicationA.boot();

            expect(config<string>("app.name")).toBe(APP_A_NAME);
            expect(app()).toBe(applicationA);

            await featureAppA.shutdown();
            FeatureTestHarness.resetFrameworkGlobals();

            const applicationB = new Application({ basePath: appBFixturePath });
            FeatureApp.adopt(applicationB, appBFixtureName);

            await applicationB.boot();

            expect(config<string>("app.name")).toBe(APP_B_NAME);
            expect(config<string>("app.name")).not.toBe(APP_A_NAME);
            expect(app()).toBe(applicationB);
            expect(app()).not.toBe(applicationA);
        }
        finally
        {
            consoleLogSpy.mockRestore();
        }
    });
});
