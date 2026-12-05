// Composed over `queue-live-app` as `modules/HostileProbe/HostileProbeModule.ts`.
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { registerHostileProbeRoutes } from "./Interface/Routes/hostile-probe.routes";

/**
 * A module the live suites of hostile requests and of the secrets sweep
 * add to the auth live fixture app, beside the shared `AuthProbe`
 * module, which already puts the session, the CSRF check and the loader
 * in the web group and configures auth. Those suites drive every auth
 * flow over a real socket, so they need a route for each call the shared
 * module has none for: using a link or a code, a change of address, an
 * account made with no password, signing in as another user, a delete,
 * pages that read the signed-in user or need a guest or a verified
 * address, a route that fails, and one the loader never runs on. This
 * module registers them.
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
