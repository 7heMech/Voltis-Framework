// Composed over `minimal-app` as `modules/Caching/CachingModule.ts`.
import { Router } from "@voltis/modules/Http/main";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { registerCachingRoutes } from "./Interface/Routes/caching.routes";

export class CachingModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the routes are registered at boot.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        registerCachingRoutes(await container.resolve(Router));
    }
}
