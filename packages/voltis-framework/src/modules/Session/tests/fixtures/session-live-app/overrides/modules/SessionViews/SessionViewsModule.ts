// Composed over `live-app` as `modules/SessionViews/SessionViewsModule.ts`.
import { Router } from "#voltis/modules/Http/main";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { registerSessionViewsRoutes } from "./Interface/Routes/session-views.routes";

// The views the session's views live suite drives over a socket,
// registered from boot() as a userland module's routes are.
export class SessionViewsModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: response.view() builds the module's views.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerSessionViewsRoutes(router);
    }
}
