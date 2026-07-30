import { Router } from "@voltis/modules/Http/main";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { registerDrainRoutes } from "./Interface/Routes/drain.routes";

export class DrainModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // No interface bindings — the controller is auto-resolved from the
        // AST dependency map.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerDrainRoutes(router);
    }
}
