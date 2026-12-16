import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { Command } from "#voltis/modules/Console/Command";
import { ConsoleExceptionHandler } from "#voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandler";
import type { ConsoleExceptionHandlerMapping } from "#voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandlerMapping";
import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";
import type { CommandClass } from "#voltis/modules/Console/Types/CommandClass";
import { resetGlobalEncryptionManager } from "#voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import { Application } from "#voltis/modules/System/Application";
import type { CommandManifest } from "#voltis/modules/Console/Manifest/CommandManifest";
import {
    resetCompiledArtefactsForTesting,
    setCompiledArtefacts,
    type CompiledArtefacts,
} from "#voltis/modules/System/CompiledArtefacts";
import { FixtureComposer } from "#voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { flushTestLogger, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The CONSOLE half of Application's public surface: the two dispatch
 * entry points (`handleCommand` / `callCommand`) and the four fluent
 * registration methods the userland ConsoleKernelDefinition funnels
 * its declared fields through. Two contracts are pinned, mirroring
 * `Application.inputTransforms()`:
 *
 *   1. Collection — pre-boot registrations accumulate (in order, with
 *      alias merge semantics) and every method returns `this`.
 *   2. Boot guards — dispatch before `boot()` and registration after
 *      `boot()` both fail loud with method-specific messages, so a
 *      too-early dispatch or too-late registration is never silently
 *      dropped.
 *
 * Actual dispatch through a booted kernel is deliberately NOT covered
 * here — that is assembled-surface behaviour owned by the feature tier.
 *
 * Each case runs over a copy of the System `app` fixture of its own, as
 * `KernelBoot` / `ApplicationInputTransforms` do.
 */

const composer = new FixtureComposer({
    fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
    temporaryDirectoryPrefix: "voltis-system-console-surface-",
});

// The copy of the System `app` fixture the running case uses, composed
// for that case alone: a boot writes under the app's storage/ folder, and
// other test files, running at the same time, copy the committed fixture.
let fixtureAppBasePath: string;

class FirstStubConsoleCommand extends Command
{
    public static readonly signature = defineSignature("stub:first");

    public handle(): void
    {
    }
}

class SecondStubConsoleCommand extends Command
{
    public static readonly signature = defineSignature("stub:second");

    public handle(): void
    {
    }
}

class StubProbeError extends Error
{
    public constructor(message: string)
    {
        super(message);
        this.name = "StubProbeError";
    }
}

class StubConsoleExceptionHandler extends ConsoleExceptionHandler
{
}

/**
 * The private collection fields the fluent methods write into. Reading
 * them directly is the narrowest way to observe what was collected
 * without booting a kernel — the same private-member pattern
 * `ApplicationInputTransforms` uses for its recording registry.
 */
type ConsoleRegistrationState = {
    readonly registeredConsoleCommands: readonly CommandClass[];
    readonly registeredConsoleExceptionHandlers: readonly ConsoleExceptionHandlerMapping[];
    readonly registeredConsoleAliases: Readonly<Record<string, string>>;
    readonly consoleCommandDiscoveryEnabled: boolean;
};

function readConsoleRegistrationState(application: Application): ConsoleRegistrationState
{
    return application as unknown as ConsoleRegistrationState;
}

function createApplication(): Application
{
    return new Application({ basePath: fixtureAppBasePath });
}

describe("Application — console surface", () => {
    beforeEach(async () => {
        fixtureAppBasePath = await composer.compose("app");
    });

    afterEach(async () => {
        await FixtureComposer.removeAll();
        resetCompiledArtefactsForTesting();

        // The post-boot guard test runs a real `Application.boot()`, which
        // installs the global encryption manager. Reset it so the boot does
        // not leak crypto availability into later suites.
        resetGlobalEncryptionManager();
    });

    describe("dispatch entry points require a booted application", () => {
        test("handleCommand() before boot() rejects with its pinned pre-boot guard message", async () => {
            const application = createApplication();

            await expect(application.handleCommand(["list"])).rejects.toThrow(
                "Cannot handle a console command before the application has booted. Call app.boot() first."
            );
        });

        test("callCommand() before boot() rejects with its own pinned pre-boot guard message", async () => {
            const application = createApplication();

            await expect(application.callCommand("stub:first")).rejects.toThrow(
                "Cannot call a console command before the application has booted. Call app.boot() first."
            );
        });
    });

    describe("fluent console registration (pre-boot collection)", () => {
        test("consoleCommands() accumulates classes across calls, in declaration order, and returns this", () => {
            const application = createApplication();

            const returnValue = application
                .consoleCommands(FirstStubConsoleCommand)
                .consoleCommands(SecondStubConsoleCommand);

            expect(returnValue).toBe(application);
            expect(readConsoleRegistrationState(application).registeredConsoleCommands).toEqual([
                FirstStubConsoleCommand,
                SecondStubConsoleCommand,
            ]);
        });

        test("consoleExceptionHandlers() accumulates mappings and returns this", () => {
            const application = createApplication();

            const mapping: ConsoleExceptionHandlerMapping = {
                exceptions: [StubProbeError],
                handler: StubConsoleExceptionHandler,
            };

            const returnValue = application.consoleExceptionHandlers(mapping);

            expect(returnValue).toBe(application);
            expect(readConsoleRegistrationState(application).registeredConsoleExceptionHandlers).toEqual([mapping]);
        });

        test("consoleCommandAliases() merges across calls with later calls winning on a shared key, and returns this", () => {
            const application = createApplication();

            const returnValue = application
                .consoleCommandAliases({ sync: "calendar:sync" })
                .consoleCommandAliases({ sync: "calendar:resync", export: "calendar:export" });

            expect(returnValue).toBe(application);
            expect(readConsoleRegistrationState(application).registeredConsoleAliases).toEqual({
                sync: "calendar:resync",
                export: "calendar:export",
            });
        });

        test("disableConsoleCommandDiscovery() flips the discovery flag off and returns this", () => {
            const application = createApplication();

            expect(readConsoleRegistrationState(application).consoleCommandDiscoveryEnabled).toBe(true);

            const returnValue = application.disableConsoleCommandDiscovery();

            expect(returnValue).toBe(application);
            expect(readConsoleRegistrationState(application).consoleCommandDiscoveryEnabled).toBe(false);
        });
    });

    describe("post-boot guards", () => {
        test("every console registration method throws its own pinned guard message after boot()", async () => {
            const application = createApplication();

            await application.boot();

            // Each message is path-unique to its method, so every
            // assertion below fails for exactly the right guard. The
            // console kernel is built lazily from these collections on
            // first dispatch — a post-boot registration would otherwise
            // be silently present-or-absent depending on dispatch
            // timing, which is exactly what the guards prevent.
            expect(() => application.consoleCommands(FirstStubConsoleCommand)).toThrow(
                "Cannot register console commands after the application has booted."
            );
            expect(() => application.consoleExceptionHandlers({
                exceptions: [StubProbeError],
                handler: StubConsoleExceptionHandler,
            })).toThrow(
                "Cannot register console exception handlers after the application has booted."
            );
            expect(() => application.consoleCommandAliases({ sync: "calendar:sync" })).toThrow(
                "Cannot register console command aliases after the application has booted."
            );
            expect(() => application.disableConsoleCommandDiscovery()).toThrow(
                "Cannot change console command discovery after the application has booted."
            );
        });
    });

    describe("resolveCommandManifest — a compiled bundle without the embedded manifest", () => {
        function stubArtefactsWithoutManifest(): CompiledArtefacts
        {
            return {
                classRegistry: {
                    byClassKey: new Map(),
                    byConstructor: new Map(),
                    moduleEntries: [],
                },
                dependencyMapPayload: {
                    schemaVersion: 2,
                    basePath: "/app",
                    entries: [],
                },
                applicationBasePath: "/app",
            };
        }

        test("yields an empty manifest with a loud warning instead of silently scanning a source tree that is not deployed", async () => {
            setCompiledArtefacts(stubArtefactsWithoutManifest());

            // Construct FIRST: the Application constructor binds its own
            // pre-config global logger, which would displace a capturing
            // logger installed earlier.
            const application = createApplication();
            const capturingLogger = installCapturingLogger();

            try
            {
                const manifestResolver = application as unknown as {
                    resolveCommandManifest(): Promise<CommandManifest>;
                    compiledBundleLacksManifest: boolean;
                };

                const commandManifest = await manifestResolver.resolveCommandManifest();
                await flushTestLogger();

                expect(commandManifest.commandNames()).toEqual([]);
                expect(manifestResolver.compiledBundleLacksManifest).toBe(true);

                const warnings = capturingLogger.transport
                    .records()
                    .filter((record) => record.message.includes("embeds no command manifest"));

                expect(warnings).toHaveLength(1);
            }
            finally
            {
                capturingLogger.restore();
            }
        });
    });
});
