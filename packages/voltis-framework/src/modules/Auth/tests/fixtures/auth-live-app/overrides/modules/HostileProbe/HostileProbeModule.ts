// Composed over `queue-live-app` as `modules/HostileProbe/HostileProbeModule.ts`.
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { registerHostileProbeRoutes } from "./Interface/Routes/hostile-probe.routes";

/**
 * A module the live suites of hostile requests and of the secrets sweep
 * add to the auth live fixture app, beside the shared `AuthProbe`
 * module, which already puts the session, the CSRF check and the loader
 * in the web group, configures auth and routes every plain call of it.
 * Those suites drive every auth flow over a real socket, and need a few
 * routes of their own: a sign-up that takes a last name and mails a
 * code, an account made with no password, the signed-in user read
 * whole, a change of address that hands auth the whole body, a page and
 * a route that fail, and a route the loader never runs on. This module
 * registers them.
 */
export class HostileProbeModule extends Module
{
    public register(): void
    {
        // Nothing to bind: the routes reach auth through its facades and context.auth.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        registerHostileProbeRoutes(await container.resolve(Router));
    }
}
