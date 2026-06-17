import { config } from "@voltis/modules/Config/Helpers/config";
import type { ConfigModuleContribution } from "@voltis/modules/Config/Types/ConfigModuleContribution";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";

/**
 * A userland module that records the order of its own lifecycle hooks so a
 * feature test can assert the userland-observable boot sequence:
 *
 *   config()  →  register()  →  boot()
 *
 * Each hook appends its name to a module-static sequence as it runs. `register()`
 * additionally captures what it can read from the merged config tree — both the
 * app-level `app.name` and the module's own contributed `lifecycle.marker`
 * namespace — to prove the `config()` contribution was merged into the tree
 * BEFORE `register()` ran (register can read it back).
 *
 * The recorder is static because Voltis constructs the module once during boot;
 * the test reads the static after `Application.boot()` completes. A dedicated
 * fixture path keeps Bun's per-path module cache from sharing this static with
 * any other boot scenario.
 */
export class LifecycleModule extends Module
{
    public static readonly hookSequence: string[] = [];

    // Declared without an initialiser so TypeScript keeps the type as
    // `string | undefined`, mirroring the register-visibility fixture — the
    // value is only known to be present at runtime after the config() merge.
    public static markerObservedDuringRegister: string | undefined;
    public static appNameObservedDuringRegister: string | undefined;

    public static reset(): void
    {
        LifecycleModule.hookSequence.length = 0;
        LifecycleModule.markerObservedDuringRegister = undefined;
        LifecycleModule.appNameObservedDuringRegister = undefined;
    }

    public override config(): ConfigModuleContribution
    {
        LifecycleModule.hookSequence.push("config");

        return {
            lifecycle: { marker: "from-config-hook" },
        };
    }

    public register(container: ServiceContainer): void
    {
        void container;

        LifecycleModule.hookSequence.push("register");
        LifecycleModule.markerObservedDuringRegister = config<string>("lifecycle.marker");
        LifecycleModule.appNameObservedDuringRegister = config<string>("app.name");
    }

    public override boot(container: ServiceContainer): void
    {
        void container;

        LifecycleModule.hookSequence.push("boot");
    }
}
