// Composed over `queue-live-app` as `modules/SignInProbe/SignInProbeModule.ts`.
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import { registerSignInProbeRoutes } from "./Interface/Routes/sign-in-probe.routes";

/**
 * A module the sign-in live suites add to the auth live fixture app,
 * beside the shared `AuthProbe` module, which already puts the session,
 * the CSRF check and the loader in the web group, configures auth and
 * routes every plain call of it. The suites also race requests of one
 * session against each other, so they need AuthProbe's calls held at a
 * named gate, and two routes of their own: a sign-up that answers the
 * whole user objects, and a request that gives the session a new ID.
 * This module registers them.
 */
export class SignInProbeModule extends Module
{
    public register(): void
    {
        // Nothing to bind: the routes reach auth through its facades and context.auth.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        registerSignInProbeRoutes(await container.resolve(Router));
    }
}
