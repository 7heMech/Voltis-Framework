import { Router } from "@voltis/modules/Http/main";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { registerGreetingRoutes } from "./Interface/Routes/greeting.routes";

export class GreetingModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind — the greeting route is a closure, not a controller.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerGreetingRoutes(router);
    }
}
