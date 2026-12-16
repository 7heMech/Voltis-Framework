// Composed over `live-app` as `modules/CsrfProbe/CsrfProbeModule.ts`.
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { Router } from "#voltis/modules/Http/main";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import { registerCsrfProbeRoutes } from "./Interface/Routes/csrf-probe.routes";

/**
 * The module the CSRF check's live cases drive the session live app
 * through. Those cases need routes behind both the session and the CSRF
 * check, as an app's web group puts them, over a session stored in
 * Postgres. It registers those routes at boot and binds nothing.
 */
export class CsrfProbeModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the routes are registered at boot.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        registerCsrfProbeRoutes(await container.resolve(Router));
    }
}
