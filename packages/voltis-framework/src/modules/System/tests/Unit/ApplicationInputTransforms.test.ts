import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { Application } from "@voltis/modules/System/Application";
import { InputTransformGlobalRegistry } from "@voltis/modules/Http/Inputs/Transforms/InputTransformGlobalRegistry";
import { resetCompiledArtefactsForTesting } from "@voltis/modules/System/CompiledArtefacts";
import { resetGlobalEncryptionManager } from "@voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import { FixtureComposer } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import type { InputTransform } from "@voltis/modules/Http/Inputs/Transforms/InputTransform";
import type { InputTransformReference } from "@voltis/modules/Http/Inputs/Transforms/InputTransform";

/**
 * Verifies the COLLECT half of the input-transform declare→collect wiring: the
 * `Application.inputTransforms(...)` fluent method that the HTTP kernel funnels
 * its declared `inputTransforms` field through.
 *
 * Two contracts are pinned here, mirroring `Application.middleware()`:
 *
 *   1. Collection — every reference passed is forwarded, in order, into the
 *      application's `InputTransformGlobalRegistry`, which is the registry the
 *      application later threads onto the system kernel at boot.
 *   2. Post-boot guard — calling the method after `boot()` has completed throws
 *      with the same guard contract `middleware()` enforces, so a transform
 *      registered too late fails loud rather than being silently dropped after
 *      the kernel has already read the registry.
 *
 * Each case runs over a copy of the System `app` fixture of its own, as
 * `KernelBoot` / `FrameworkModuleBootLifecycle` do — a complete, bootable mock
 * app (all required config files present, one userland module).
 */

const composer = new FixtureComposer({
    fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
    temporaryDirectoryPrefix: "voltis-system-input-transforms-",
});

// The copy of the System `app` fixture the running case uses, composed
// for that case alone: a boot writes under the app's storage/ folder, and
// other test files, running at the same time, copy the committed fixture.
let fixtureAppBasePath: string;

// Distinct transform class identities. The registry / application never invoke
// apply(); these exist purely as reference values to forward and read back.
// apply() is an identity passthrough so each class still satisfies the contract.
class FirstStubInputTransform implements InputTransform
{
    public apply(input: unknown): unknown
    {
        return input;
    }
}

class SecondStubInputTransform implements InputTransform
{
    public apply(input: unknown): unknown
    {
        return input;
    }
}

class ThirdStubInputTransform implements InputTransform
{
    public apply(input: unknown): unknown
    {
        return input;
    }
}

/**
 * A registry that records the exact reference arrays handed to it, in call
 * order, so a test can assert what `Application.inputTransforms(...)` forwarded
 * without reaching past the application's public surface a second time. It
 * extends the real registry so it is type-compatible with the private field it
 * replaces; only `registerInputTransforms` is observed.
 */
class RecordingInputTransformGlobalRegistry extends InputTransformGlobalRegistry
{
    public readonly registerCalls: InputTransformReference[][] = [];

    public override registerInputTransforms(...references: InputTransformReference[]): this
    {
        this.registerCalls.push(references);

        return super.registerInputTransforms(...references);
    }
}

// Swap the application's private registry for a recording double. The codebase
// already reaches private members this way in unit tests (see
// ServiceProvider.test.ts); here it is the narrowest way to observe what the
// fluent method forwards into the registry it owns.
function installRecordingRegistry(application: Application): RecordingInputTransformGlobalRegistry
{
    const recordingRegistry = new RecordingInputTransformGlobalRegistry();

    (application as unknown as { inputTransformGlobalRegistry: InputTransformGlobalRegistry })
        .inputTransformGlobalRegistry = recordingRegistry;

    return recordingRegistry;
}

describe("Application.inputTransforms", () => {
    beforeEach(async () => {
        fixtureAppBasePath = await composer.compose("app");
    });

    afterEach(async () => {
        await FixtureComposer.removeAll();
        resetCompiledArtefactsForTesting();

        // The post-boot guard test runs a real `Application.boot()`, which installs
        // the global encryption manager. Reset it so the boot does not leak crypto
        // availability into later suites — `HttpFrameworkModuleCookies` asserts a
        // non-excepted cookie FAILS to encrypt precisely because no encryption
        // manager is configured, which only holds when this global stays unset.
        resetGlobalEncryptionManager();
    });

    describe("collection (pre-boot happy path)", () => {
        test("forwards a single call's references into the registry in declaration order", () => {
            const application = new Application({ basePath: fixtureAppBasePath });
            const recordingRegistry = installRecordingRegistry(application);

            application.inputTransforms(FirstStubInputTransform, SecondStubInputTransform);

            // The registry's own `transforms` snapshot is the durable collected
            // order the kernel will read at boot — assert it directly, plus the
            // call-shape it arrived as.
            expect(recordingRegistry.transforms).toEqual([
                FirstStubInputTransform,
                SecondStubInputTransform,
            ]);
            expect(recordingRegistry.registerCalls).toHaveLength(1);
            expect(recordingRegistry.registerCalls[0]).toEqual([
                FirstStubInputTransform,
                SecondStubInputTransform,
            ]);
        });

        test("accumulates references across successive calls, preserving cross-call order", () => {
            const application = new Application({ basePath: fixtureAppBasePath });
            const recordingRegistry = installRecordingRegistry(application);

            application.inputTransforms(FirstStubInputTransform);
            application.inputTransforms(SecondStubInputTransform, ThirdStubInputTransform);

            // Two fluent calls → two register calls → one flat ordered list. This
            // is the multi-call collection contract: nothing is overwritten and
            // the apply order is first-declared-first.
            expect(recordingRegistry.registerCalls).toHaveLength(2);
            expect(recordingRegistry.transforms).toEqual([
                FirstStubInputTransform,
                SecondStubInputTransform,
                ThirdStubInputTransform,
            ]);
        });

        test("preserves a duplicate reference rather than de-duplicating it", () => {
            // Edge case the registry documents explicitly: input transforms are
            // ordered and duplicates are permitted — a transform listed twice
            // runs twice, which is the author's explicit choice. The application
            // method must not silently collapse duplicates.
            const application = new Application({ basePath: fixtureAppBasePath });
            const recordingRegistry = installRecordingRegistry(application);

            application.inputTransforms(FirstStubInputTransform, FirstStubInputTransform);

            expect(recordingRegistry.transforms).toEqual([
                FirstStubInputTransform,
                FirstStubInputTransform,
            ]);
        });

        test("a call with no references is a no-op that registers nothing", () => {
            // Mirrors the kernel's `length > 0` guard from the other side: even
            // if the method is reached with an empty spread it must not invent a
            // phantom transform.
            const application = new Application({ basePath: fixtureAppBasePath });
            const recordingRegistry = installRecordingRegistry(application);

            application.inputTransforms();

            expect(recordingRegistry.transforms).toEqual([]);
        });

        test("returns the application instance so calls remain chainable", () => {
            // Parity with `middleware()` / `afterMiddleware()`: the fluent
            // methods return `this`. A kernel or userland caller relies on this
            // to chain registrations.
            const application = new Application({ basePath: fixtureAppBasePath });
            installRecordingRegistry(application);

            const returnValue = application.inputTransforms(FirstStubInputTransform);

            expect(returnValue).toBe(application);
        });
    });

    describe("post-boot guard", () => {
        test("throws the boot-state guard error when called after the application has booted", async () => {
            const application = new Application({ basePath: fixtureAppBasePath });

            await application.boot();

            // Pin the specific guard: the message is path-unique to the
            // post-boot check, so this fails for the right reason rather than
            // any incidental throw. The kernel has already read the transform
            // registry by now, so a late registration would be silently lost —
            // the guard exists to turn that into a loud failure.
            expect(() => application.inputTransforms(FirstStubInputTransform)).toThrow(
                "Cannot register input transforms after the application has booted."
            );
        });
    });
});
