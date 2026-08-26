import { Router } from "@voltis/modules/Http/main";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { registerProbeRoutes } from "./Interface/Routes/probe.routes";

export class ProbeModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind — the module exists for its route and its
        // auto-discovered console command.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerProbeRoutes(router);
    }
}
