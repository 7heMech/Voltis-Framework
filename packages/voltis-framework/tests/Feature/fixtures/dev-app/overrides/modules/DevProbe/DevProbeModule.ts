// Composed over `detached-server-app` as `modules/DevProbe/DevProbeModule.ts`.
import { Router } from "#voltis/modules/Http/main";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { registerDevProbeRoutes } from "./Interface/Routes/dev-probe.routes";

/**
 * The module the `voltis dev` feature tests change to have the server
 * restarted, and whose slow route holds a request in flight across the
 * restart.
 */
export class DevProbeModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the probe route is a closure.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerDevProbeRoutes(router);
    }
}
