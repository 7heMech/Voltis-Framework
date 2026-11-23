// Composed over `minimal-app` as `modules/Pages/PagesModule.ts`.
import { Router } from "@voltis/modules/Http/main";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { registerPagesRoutes } from "./Interface/Routes/pages.routes";

// The views scenario's module: a server-rendered page and the fallback
// route, registered from boot() as a userland module's routes are.
export class PagesModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: response.view() builds the module's views.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerPagesRoutes(router);
    }
}
