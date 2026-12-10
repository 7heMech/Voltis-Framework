// Composed over `minimal-app` as `modules/CrashProbe/CrashProbeModule.ts`.
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Router } from "@voltis/modules/Http/main";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { registerCrashProbeRoutes } from "./Interface/Routes/crash-probe.routes";

/**
 * The module whose routes and commands fail in each of the ways no kernel
 * catches, for the uncaught-failure feature tests. Its commands are found
 * by the command scan of `Interface/Commands/`.
 */
export class CrashProbeModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the probe routes are closures, not controllers.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        registerCrashProbeRoutes(await container.resolve(Router));
    }
}
