// Composed over `queue-live-app` as `modules/SignInProbe/SignInProbeModule.ts`.
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { registerSignInProbeRoutes } from "./Interface/Routes/sign-in-probe.routes";

/**
 * A module the sign-in live suites add to the auth live fixture app,
 * beside the shared `AuthProbe` module, which already puts the session,
 * the CSRF check and the loader in the web group and configures auth.
 * The suites need routes the shared module does not have: the calls
 * that change a session's user or end a user's sessions, routes that
 * need a signed-in user and a verified address, and the same calls held
 * at a named gate for a case to race another request against. This
 * module registers them.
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
