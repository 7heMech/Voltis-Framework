// Composed over `live-app` as `modules/SessionProbe/SessionProbeModule.ts`.
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Router } from "@voltis/modules/Http/main";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { registerSessionProbeRoutes } from "./Interface/Routes/session-probe.routes";

export class SessionProbeModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the routes are registered at boot.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        registerSessionProbeRoutes(await container.resolve(Router));
    }
}
