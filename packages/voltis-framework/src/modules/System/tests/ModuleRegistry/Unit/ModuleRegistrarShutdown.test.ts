import { describe, expect, test } from "bun:test";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { FrameworkModule } from "@voltis/modules/System/FrameworkModule";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import type { LoadedModule } from "@voltis/modules/System/ModuleRegistry/ModuleLoader";
import { ModuleRegistrar } from "@voltis/modules/System/ModuleRegistry/ModuleRegistrar";
import type { ModuleShutdownFailure } from "@voltis/modules/System/Shutdown/ShutdownReport";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * Every fake module in this file writes into one shared journal, so an
 * ordering assertion reads as a single exact sequence rather than a set of
 * per-module counters. `containersSeen` records the container each hook was
 * handed, by identity.
 */
abstract class JournallingModule extends Module
{
    public readonly containersSeen: ServiceContainer[] = [];
    protected readonly journal: string[];
    protected readonly label: string;

    public constructor(journal: string[], label: string)
    {
        super();

        this.journal = journal;
        this.label = label;
    }

    public register(_container: ServiceContainer): void
    {
        // Registration plays no part in teardown; the abstract contract still needs a body.
    }
}

class TeardownRecordingModule extends JournallingModule
{
    public override shutdown(container: ServiceContainer): void
    {
        this.containersSeen.push(container);
        this.journal.push(`hook:${this.label}`);
    }
}

/**
 * Distinctly-named subclasses so a naming assertion pins the class name, not
 * just the source file path that accompanies it.
 */
class AlphaTeardownModule extends TeardownRecordingModule {}
class BetaTeardownModule extends TeardownRecordingModule {}
class GammaTeardownModule extends TeardownRecordingModule {}

/** Brackets its hook with start/end entries so "awaited" is provable from the journal alone. */
class AsyncTeardownRecordingModule extends JournallingModule
{
    public override async shutdown(container: ServiceContainer): Promise<void>
    {
        this.containersSeen.push(container);
        this.journal.push(`hook:${this.label}:start`);

        await new Promise<void>((resolve) => { setTimeout(resolve, 5); });

        this.journal.push(`hook:${this.label}:end`);
    }
}

class ThrowingTeardownModule extends JournallingModule
{
    private readonly thrownValue: unknown;

    public constructor(journal: string[], label: string, thrownValue: unknown)
    {
        super(journal, label);

        this.thrownValue = thrownValue;
    }

    public override shutdown(_container: ServiceContainer): void
    {
        this.journal.push(`hook:${this.label}`);

        throw this.thrownValue;
    }
}

/** Rejects only after yielding to the event loop, so the failure arrives asynchronously. */
class RejectingTeardownModule extends JournallingModule
{
    private readonly rejectionValue: unknown;

    public constructor(journal: string[], label: string, rejectionValue: unknown)
    {
        super(journal, label);

        this.rejectionValue = rejectionValue;
    }

    public override async shutdown(_container: ServiceContainer): Promise<void>
    {
        this.journal.push(`hook:${this.label}`);

        await new Promise<void>((resolve) => { setTimeout(resolve, 1); });

        throw this.rejectionValue;
    }
}

/** Declares no `shutdown()` override at all — exercises the `Module` base-class default. */
class DefaultTeardownModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to register; this module exists to exercise the inherited shutdown default.
    }
}

/** Declares no `shutdown()` override — exercises the `FrameworkModule` base-class default. */
class DefaultTeardownFrameworkModule extends FrameworkModule
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to register; this module exists to exercise the inherited shutdown default.
    }
}

/** Carries its own static `displayName` — the minification-safe naming path. */
class RenamedTeardownModule extends TeardownRecordingModule
{
    public static readonly displayName = "BillingModule";
}

/** Inherits `displayName` from its base but declares none of its own. */
class HeirOfRenamedTeardownModule extends RenamedTeardownModule {}

/** Calls back into the registrar from inside its own hook, exactly once. */
class ReEntrantTeardownModule extends JournallingModule
{
    public nestedFailures: readonly ModuleShutdownFailure[] | null = null;
    private readonly runNestedPass: () => Promise<readonly ModuleShutdownFailure[]>;
    private hasReEntered = false;

    public constructor(
        journal: string[],
        label: string,
        runNestedPass: () => Promise<readonly ModuleShutdownFailure[]>
    )
    {
        super(journal, label);

        this.runNestedPass = runNestedPass;
    }

    public override async shutdown(_container: ServiceContainer): Promise<void>
    {
        this.journal.push(`hook:${this.label}:enter`);

        if (this.hasReEntered === false)
        {
            this.hasReEntered = true;
            this.nestedFailures = await this.runNestedPass();
        }

        this.journal.push(`hook:${this.label}:exit`);
    }
}

function asLoadedModule(sourceFilePath: string, moduleInstance: Module): LoadedModule
{
    return { sourceFilePath: sourceFilePath, moduleInstance: moduleInstance };
}

/**
 * A container stand-in that fails loud on any property access. Used to pin
 * that an un-overridden `shutdown()` is a genuine no-op rather than a hook
 * that quietly reads from the container it is handed.
 */
function createUntouchableContainer(): ServiceContainer
{
    const tripwireContainer = new Proxy({}, {
        get: function(_target: object, propertyKey: string | symbol): never
        {
            throw new Error(
                `The default shutdown hook read '${String(propertyKey)}' from the container — it must do nothing at all.`
            );
        },
    });

    return tripwireContainer as unknown as ServiceContainer;
}

function countJournalEntries(journal: readonly string[], entry: string): number
{
    return journal.filter((journalEntry) => journalEntry === entry).length;
}

describe("ModuleRegistrar.shutdownAll() — reverse-order userland module teardown", () => {
    describe("teardown order", () => {
        test("runs every module's shutdown() hook in reverse registration order", async () => {
            // Registered alpha -> beta -> gamma, so teardown must run gamma -> beta -> alpha:
            // dependents tear down before the dependencies they were booted on top of.
            const journal: string[] = [];
            const loadedModules: LoadedModule[] = [
                asLoadedModule("modules/Alpha/AlphaModule.ts", new TeardownRecordingModule(journal, "alpha")),
                asLoadedModule("modules/Beta/BetaModule.ts", new TeardownRecordingModule(journal, "beta")),
                asLoadedModule("modules/Gamma/GammaModule.ts", new TeardownRecordingModule(journal, "gamma")),
            ];

            const failures = await new ModuleRegistrar(loadedModules).shutdownAll(createTestServiceContainer());

            expect(journal).toEqual(["hook:gamma", "hook:beta", "hook:alpha"]);
            expect(failures).toEqual([]);
        });

        test("awaits each async hook to completion before starting the next module's hook", async () => {
            // Sequencing is proven by the journal, never by wall-clock timing: if the
            // `await` were dropped, all three "start" entries would precede all three
            // "end" entries instead of interleaving in pairs.
            const journal: string[] = [];
            const loadedModules: LoadedModule[] = [
                asLoadedModule("modules/Alpha/AlphaModule.ts", new AsyncTeardownRecordingModule(journal, "alpha")),
                asLoadedModule("modules/Beta/BetaModule.ts", new AsyncTeardownRecordingModule(journal, "beta")),
                asLoadedModule("modules/Gamma/GammaModule.ts", new AsyncTeardownRecordingModule(journal, "gamma")),
            ];

            await new ModuleRegistrar(loadedModules).shutdownAll(createTestServiceContainer());

            expect(journal).toEqual([
                "hook:gamma:start",
                "hook:gamma:end",
                "hook:beta:start",
                "hook:beta:end",
                "hook:alpha:start",
                "hook:alpha:end",
            ]);
        });

        test("reverses a copy of the module list, so a second pass repeats the identical reverse order", async () => {
            // Reversing the registrar's own array in place would flip the order on the
            // second pass (alpha, beta, gamma) and corrupt every later reader of the list.
            const journal: string[] = [];
            const loadedModules: LoadedModule[] = [
                asLoadedModule("modules/Alpha/AlphaModule.ts", new TeardownRecordingModule(journal, "alpha")),
                asLoadedModule("modules/Beta/BetaModule.ts", new TeardownRecordingModule(journal, "beta")),
                asLoadedModule("modules/Gamma/GammaModule.ts", new TeardownRecordingModule(journal, "gamma")),
            ];

            const registrar = new ModuleRegistrar(loadedModules);
            const container = createTestServiceContainer();

            await registrar.shutdownAll(container);
            journal.length = 0;
            await registrar.shutdownAll(container);

            expect(journal).toEqual(["hook:gamma", "hook:beta", "hook:alpha"]);
            expect(loadedModules[0].sourceFilePath).toBe("modules/Alpha/AlphaModule.ts");
            expect(loadedModules[2].sourceFilePath).toBe("modules/Gamma/GammaModule.ts");
        });

        test("a single registered module tears down once — reversal is a no-op at length one", async () => {
            const journal: string[] = [];
            const loadedModules: LoadedModule[] = [
                asLoadedModule("modules/Solo/SoloModule.ts", new TeardownRecordingModule(journal, "solo")),
            ];

            const failures = await new ModuleRegistrar(loadedModules).shutdownAll(createTestServiceContainer());

            expect(journal).toEqual(["hook:solo"]);
            expect(failures).toEqual([]);
        });
    });

    describe("container propagation", () => {
        test("hands the very same container instance to every module hook", async () => {
            const journal: string[] = [];
            const alphaModule = new TeardownRecordingModule(journal, "alpha");
            const betaModule = new TeardownRecordingModule(journal, "beta");
            const container = createTestServiceContainer();

            await new ModuleRegistrar([
                asLoadedModule("modules/Alpha/AlphaModule.ts", alphaModule),
                asLoadedModule("modules/Beta/BetaModule.ts", betaModule),
            ]).shutdownAll(container);

            expect(alphaModule.containersSeen).toHaveLength(1);
            expect(betaModule.containersSeen).toHaveLength(1);
            expect(alphaModule.containersSeen[0]).toBe(container);
            expect(betaModule.containersSeen[0]).toBe(container);
        });
    });

    describe("onModuleHook observer", () => {
        test("fires immediately before each hook, so a hook that then hangs is already named", async () => {
            // The observer exists so the shutdown watchdog can report which module was
            // in flight. That is only true if the notification precedes the hook call.
            const journal: string[] = [];
            const loadedModules: LoadedModule[] = [
                asLoadedModule("modules/Alpha/AlphaModule.ts", new TeardownRecordingModule(journal, "alpha")),
                asLoadedModule("modules/Beta/BetaModule.ts", new TeardownRecordingModule(journal, "beta")),
            ];

            await new ModuleRegistrar(loadedModules).shutdownAll(
                createTestServiceContainer(),
                (moduleName: string) => { journal.push(`observed:${moduleName}`); }
            );

            expect(journal).toEqual([
                "observed:TeardownRecordingModule (modules/Beta/BetaModule.ts)",
                "hook:beta",
                "observed:TeardownRecordingModule (modules/Alpha/AlphaModule.ts)",
                "hook:alpha",
            ]);
        });

        test("is optional — the whole pass still runs when no observer is supplied", async () => {
            const journal: string[] = [];
            const loadedModules: LoadedModule[] = [
                asLoadedModule("modules/Alpha/AlphaModule.ts", new TeardownRecordingModule(journal, "alpha")),
                asLoadedModule("modules/Beta/BetaModule.ts", new TeardownRecordingModule(journal, "beta")),
            ];

            const failures = await new ModuleRegistrar(loadedModules).shutdownAll(createTestServiceContainer());

            expect(journal).toEqual(["hook:beta", "hook:alpha"]);
            expect(failures).toEqual([]);
        });

        test("an observer that throws propagates out of shutdownAll — it runs outside the per-hook try/catch, so the pass stops rather than collecting a failure", async () => {
            // Observer failures are NOT the continue-on-error path: the notification sits
            // ahead of the try block, so its error escapes the returned promise instead of
            // landing in the failures array, and no hook runs at all.
            const journal: string[] = [];
            const observerError = new Error("shutdown observer refused to record the in-flight module");
            const loadedModules: LoadedModule[] = [
                asLoadedModule("modules/Alpha/AlphaModule.ts", new TeardownRecordingModule(journal, "alpha")),
                asLoadedModule("modules/Beta/BetaModule.ts", new TeardownRecordingModule(journal, "beta")),
            ];

            let caughtError: unknown = null;

            try
            {
                await new ModuleRegistrar(loadedModules).shutdownAll(
                    createTestServiceContainer(),
                    () => { throw observerError; }
                );
            }
            catch (error)
            {
                caughtError = error;
            }

            expect(caughtError).toBe(observerError);
            expect((caughtError as Error).message).toContain("refused to record the in-flight module");
            expect(journal).toEqual([]);
        });
    });

    describe("module naming", () => {
        test("names each module as 'ClassName (sourceFilePath)'", async () => {
            const journal: string[] = [];
            const observedNames: string[] = [];
            const loadedModules: LoadedModule[] = [
                asLoadedModule("modules/Alpha/AlphaModule.ts", new AlphaTeardownModule(journal, "alpha")),
                asLoadedModule("modules/Beta/BetaModule.ts", new BetaTeardownModule(journal, "beta")),
                asLoadedModule("shared/SharedModule.ts", new GammaTeardownModule(journal, "gamma")),
            ];

            await new ModuleRegistrar(loadedModules).shutdownAll(
                createTestServiceContainer(),
                (moduleName: string) => { observedNames.push(moduleName); }
            );

            expect(observedNames).toEqual([
                "GammaTeardownModule (shared/SharedModule.ts)",
                "BetaTeardownModule (modules/Beta/BetaModule.ts)",
                "AlphaTeardownModule (modules/Alpha/AlphaModule.ts)",
            ]);
        });

        test("prefers a module's own static displayName over its class name, so names stay readable under minification", async () => {
            const journal: string[] = [];
            const observedNames: string[] = [];
            const loadedModules: LoadedModule[] = [
                asLoadedModule("modules/Billing/BillingModule.ts", new RenamedTeardownModule(journal, "billing")),
            ];

            await new ModuleRegistrar(loadedModules).shutdownAll(
                createTestServiceContainer(),
                (moduleName: string) => { observedNames.push(moduleName); }
            );

            expect(observedNames).toEqual(["BillingModule (modules/Billing/BillingModule.ts)"]);
            expect(observedNames[0]).not.toContain("RenamedTeardownModule");
        });

        test("ignores a displayName inherited from a base class and reports the subclass's own class name", async () => {
            // Statics are inherited, so a subclass with no displayName of its own would
            // otherwise be reported under its base class's name in every diagnostic.
            const journal: string[] = [];
            const observedNames: string[] = [];
            const loadedModules: LoadedModule[] = [
                asLoadedModule("modules/Heir/HeirModule.ts", new HeirOfRenamedTeardownModule(journal, "heir")),
            ];

            await new ModuleRegistrar(loadedModules).shutdownAll(
                createTestServiceContainer(),
                (moduleName: string) => { observedNames.push(moduleName); }
            );

            expect(observedNames).toEqual(["HeirOfRenamedTeardownModule (modules/Heir/HeirModule.ts)"]);
            expect(observedNames[0]).not.toContain("BillingModule");
        });

        test("reproduces the source file path verbatim — no Unicode normalisation, no truncation", async () => {
            // Decomposed 'e' + U+0301 combining acute, plus an astral-plane emoji whose
            // surrogate pair makes String.length exceed its code-point count.
            const decomposedEmojiPath = "modules/Cafe\u0301/Bill\u{1F600}Module.ts";
            const journal: string[] = [];
            const observedNames: string[] = [];

            await new ModuleRegistrar([
                asLoadedModule(decomposedEmojiPath, new AlphaTeardownModule(journal, "alpha")),
            ]).shutdownAll(
                createTestServiceContainer(),
                (moduleName: string) => { observedNames.push(moduleName); }
            );

            expect(observedNames).toEqual([`AlphaTeardownModule (${decomposedEmojiPath})`]);
            expect(observedNames[0].normalize("NFC")).not.toBe(observedNames[0]);
            expect(observedNames[0]).toHaveLength("AlphaTeardownModule (".length + decomposedEmojiPath.length + 1);
        });
    });

    describe("continue-on-error", () => {
        test("collects a throwing hook as a failure and still tears down the remaining, earlier-registered modules", async () => {
            // gamma throws; beta and alpha were registered before it and must still run.
            const journal: string[] = [];
            const gammaError = new Error("gamma could not close its connection pool");
            const loadedModules: LoadedModule[] = [
                asLoadedModule("modules/Alpha/AlphaModule.ts", new TeardownRecordingModule(journal, "alpha")),
                asLoadedModule("modules/Beta/BetaModule.ts", new TeardownRecordingModule(journal, "beta")),
                asLoadedModule("modules/Gamma/GammaModule.ts", new ThrowingTeardownModule(journal, "gamma", gammaError)),
            ];

            const failures = await new ModuleRegistrar(loadedModules).shutdownAll(createTestServiceContainer());

            expect(journal).toEqual(["hook:gamma", "hook:beta", "hook:alpha"]);
            expect(failures).toHaveLength(1);
            expect(failures[0].moduleName).toBe("ThrowingTeardownModule (modules/Gamma/GammaModule.ts)");
            expect(failures[0].error).toBe(gammaError);
        });

        test("collects a rejecting async hook exactly as it collects a synchronous throw", async () => {
            const journal: string[] = [];
            const betaError = new Error("beta's flush never completed");
            const loadedModules: LoadedModule[] = [
                asLoadedModule("modules/Alpha/AlphaModule.ts", new TeardownRecordingModule(journal, "alpha")),
                asLoadedModule("modules/Beta/BetaModule.ts", new RejectingTeardownModule(journal, "beta", betaError)),
            ];

            const failures = await new ModuleRegistrar(loadedModules).shutdownAll(createTestServiceContainer());

            expect(journal).toEqual(["hook:beta", "hook:alpha"]);
            expect(failures).toHaveLength(1);
            expect(failures[0].moduleName).toBe("RejectingTeardownModule (modules/Beta/BetaModule.ts)");
            expect(failures[0].error).toBe(betaError);
        });

        test("collects every failure when several hooks fail, ordered by reverse iteration rather than registration", async () => {
            const journal: string[] = [];
            const alphaError = new Error("alpha teardown failed");
            const gammaError = new Error("gamma teardown failed");
            const loadedModules: LoadedModule[] = [
                asLoadedModule("modules/Alpha/AlphaModule.ts", new ThrowingTeardownModule(journal, "alpha", alphaError)),
                asLoadedModule("modules/Beta/BetaModule.ts", new TeardownRecordingModule(journal, "beta")),
                asLoadedModule("modules/Gamma/GammaModule.ts", new RejectingTeardownModule(journal, "gamma", gammaError)),
            ];

            const failures = await new ModuleRegistrar(loadedModules).shutdownAll(createTestServiceContainer());

            expect(journal).toEqual(["hook:gamma", "hook:beta", "hook:alpha"]);
            expect(failures.map((failure) => failure.moduleName)).toEqual([
                "RejectingTeardownModule (modules/Gamma/GammaModule.ts)",
                "ThrowingTeardownModule (modules/Alpha/AlphaModule.ts)",
            ]);
            expect(failures[0].error).toBe(gammaError);
            expect(failures[1].error).toBe(alphaError);
        });

        test("returns an empty failures array when every hook succeeds", async () => {
            const journal: string[] = [];
            const loadedModules: LoadedModule[] = [
                asLoadedModule("modules/Alpha/AlphaModule.ts", new TeardownRecordingModule(journal, "alpha")),
                asLoadedModule("modules/Beta/BetaModule.ts", new AsyncTeardownRecordingModule(journal, "beta")),
            ];

            const failures = await new ModuleRegistrar(loadedModules).shutdownAll(createTestServiceContainer());

            expect(failures).toEqual([]);
        });

        test("collects a non-Error thrown value verbatim — a thrown string is stored unwrapped", async () => {
            // Hooks are userland code and may throw anything at all; the collector must
            // not assume an Error, and must not coerce or wrap what it caught.
            const journal: string[] = [];
            const loadedModules: LoadedModule[] = [
                asLoadedModule("modules/Alpha/AlphaModule.ts", new TeardownRecordingModule(journal, "alpha")),
                asLoadedModule(
                    "modules/Beta/BetaModule.ts",
                    new ThrowingTeardownModule(journal, "beta", "beta threw a bare string")
                ),
            ];

            const failures = await new ModuleRegistrar(loadedModules).shutdownAll(createTestServiceContainer());

            expect(journal).toEqual(["hook:beta", "hook:alpha"]);
            expect(failures).toHaveLength(1);
            expect(failures[0].error).toBe("beta threw a bare string");
            expect(failures[0].moduleName).toBe("ThrowingTeardownModule (modules/Beta/BetaModule.ts)");
        });

        test("collects a hook that throws undefined — the failure is recorded even though the thrown value is absent", async () => {
            // `throw undefined` is legal JavaScript. A collector that tested the caught
            // value for truthiness would drop this failure entirely, so the recorded entry
            // is asserted structurally rather than by inspecting the value alone.
            const journal: string[] = [];
            const loadedModules: LoadedModule[] = [
                asLoadedModule("modules/Alpha/AlphaModule.ts", new TeardownRecordingModule(journal, "alpha")),
                asLoadedModule("modules/Beta/BetaModule.ts", new ThrowingTeardownModule(journal, "beta", undefined)),
            ];

            const failures = await new ModuleRegistrar(loadedModules).shutdownAll(createTestServiceContainer());

            expect(journal).toEqual(["hook:beta", "hook:alpha"]);
            expect(failures).toHaveLength(1);
            expect(failures[0].moduleName).toBe("ThrowingTeardownModule (modules/Beta/BetaModule.ts)");
            expect(Object.hasOwn(failures[0], "error")).toBe(true);
            expect(failures[0].error).toBeUndefined();
        });
    });

    describe("empty and duplicated module lists", () => {
        test("an empty module list returns no failures and never invokes the observer", async () => {
            const observedNames: string[] = [];

            const failures = await new ModuleRegistrar([]).shutdownAll(
                createTestServiceContainer(),
                (moduleName: string) => { observedNames.push(moduleName); }
            );

            expect(failures).toEqual([]);
            expect(observedNames).toEqual([]);
        });

        test("the same module instance registered under two paths tears down once per entry, named by each entry's own path", async () => {
            // The registrar keys nothing by instance identity: it walks entries, so a
            // duplicated instance is torn down twice rather than de-duplicated.
            const journal: string[] = [];
            const observedNames: string[] = [];
            const sharedInstance = new AlphaTeardownModule(journal, "shared");

            await new ModuleRegistrar([
                asLoadedModule("modules/First/FirstModule.ts", sharedInstance),
                asLoadedModule("modules/Second/SecondModule.ts", sharedInstance),
            ]).shutdownAll(
                createTestServiceContainer(),
                (moduleName: string) => { observedNames.push(moduleName); }
            );

            expect(journal).toEqual(["hook:shared", "hook:shared"]);
            expect(observedNames).toEqual([
                "AlphaTeardownModule (modules/Second/SecondModule.ts)",
                "AlphaTeardownModule (modules/First/FirstModule.ts)",
            ]);
        });
    });

    describe("base-class shutdown defaults", () => {
        test("Module.shutdown() defaults to a genuine no-op — it returns undefined and never reads the container it is handed", () => {
            const moduleWithoutOverride = new DefaultTeardownModule();

            const hookResult = moduleWithoutOverride.shutdown(createUntouchableContainer());

            expect(hookResult).toBeUndefined();
        });

        test("a module that never overrides shutdown() completes the registrar pass with no failures", async () => {
            const observedNames: string[] = [];

            const failures = await new ModuleRegistrar([
                asLoadedModule("modules/Quiet/QuietModule.ts", new DefaultTeardownModule()),
            ]).shutdownAll(
                createTestServiceContainer(),
                (moduleName: string) => { observedNames.push(moduleName); }
            );

            expect(failures).toEqual([]);
            expect(observedNames).toEqual(["DefaultTeardownModule (modules/Quiet/QuietModule.ts)"]);
        });

        test("FrameworkModule.shutdown() defaults to the same container-free no-op", () => {
            const frameworkModuleWithoutOverride = new DefaultTeardownFrameworkModule();

            const hookResult = frameworkModuleWithoutOverride.shutdown(createUntouchableContainer());

            expect(hookResult).toBeUndefined();
        });
    });

    describe("re-entrancy and overlapping passes", () => {
        test("a hook that calls shutdownAll() again gets a full independent pass — the registrar keeps no per-run state, so de-duplication is the module's own responsibility", async () => {
            const journal: string[] = [];
            const container = createTestServiceContainer();
            let registrar: ModuleRegistrar | null = null;

            const reEntrantModule = new ReEntrantTeardownModule(
                journal,
                "gamma",
                () => (registrar as ModuleRegistrar).shutdownAll(container)
            );

            registrar = new ModuleRegistrar([
                asLoadedModule("modules/Alpha/AlphaModule.ts", new TeardownRecordingModule(journal, "alpha")),
                asLoadedModule("modules/Beta/BetaModule.ts", new TeardownRecordingModule(journal, "beta")),
                asLoadedModule("modules/Gamma/GammaModule.ts", reEntrantModule),
            ]);

            const outerFailures = await registrar.shutdownAll(container);

            // The nested pass runs to completion inside gamma's own hook, and only then
            // does the outer pass continue with beta and alpha.
            expect(journal).toEqual([
                "hook:gamma:enter",
                "hook:gamma:enter",
                "hook:gamma:exit",
                "hook:beta",
                "hook:alpha",
                "hook:gamma:exit",
                "hook:beta",
                "hook:alpha",
            ]);
            expect(outerFailures).toEqual([]);
            expect(reEntrantModule.nestedFailures).toEqual([]);
            expect(reEntrantModule.nestedFailures).not.toBe(outerFailures);
        });

        test("two concurrent passes each run every hook once and collect their failures into separate arrays", async () => {
            const journal: string[] = [];
            const firstPassNames: string[] = [];
            const secondPassNames: string[] = [];
            const betaError = new Error("beta teardown failed in both passes");
            const container = createTestServiceContainer();

            const registrar = new ModuleRegistrar([
                asLoadedModule("modules/Alpha/AlphaModule.ts", new AsyncTeardownRecordingModule(journal, "alpha")),
                asLoadedModule("modules/Beta/BetaModule.ts", new RejectingTeardownModule(journal, "beta", betaError)),
            ]);

            const [firstFailures, secondFailures] = await Promise.all([
                registrar.shutdownAll(container, (moduleName: string) => { firstPassNames.push(moduleName); }),
                registrar.shutdownAll(container, (moduleName: string) => { secondPassNames.push(moduleName); }),
            ]);

            // Passes may interleave with each other, but each one keeps its own reverse
            // order internally and owns its own failures array.
            expect(firstPassNames).toEqual([
                "RejectingTeardownModule (modules/Beta/BetaModule.ts)",
                "AsyncTeardownRecordingModule (modules/Alpha/AlphaModule.ts)",
            ]);
            expect(secondPassNames).toEqual(firstPassNames);
            expect(countJournalEntries(journal, "hook:beta")).toBe(2);
            expect(countJournalEntries(journal, "hook:alpha:start")).toBe(2);
            expect(countJournalEntries(journal, "hook:alpha:end")).toBe(2);
            expect(firstFailures).toHaveLength(1);
            expect(secondFailures).toHaveLength(1);
            expect(firstFailures[0].error).toBe(betaError);
            expect(secondFailures[0].error).toBe(betaError);
            expect(firstFailures).not.toBe(secondFailures);
        });
    });
});
