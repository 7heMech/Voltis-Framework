// Composed over `minimal-app` as `modules/ShutdownProbe/ShutdownProbeModule.ts`.
import { Router } from "@voltis/modules/Http/main";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { registerShutdownProbeRoutes } from "./Interface/Routes/shutdown-probe.routes";

export class ShutdownProbeModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind — the probe routes are closures, not controllers.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerShutdownProbeRoutes(router);
    }
}
