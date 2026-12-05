// Composed over `queue-live-app` as `modules/ImpersonationProbe/ImpersonationProbeModule.ts`.
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { SessionManager } from "@voltis/modules/Session/SessionManager";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { registerImpersonationProbeRoutes } from "./Interface/Routes/impersonation-probe.routes";

/**
 * The module the live cases about signing in as another user, open
 * streams and the browser client add to the auth live fixture. It only
 * registers its routes: the session, the CSRF check, the loader and
 * auth itself are the AuthProbe module's, which those cases compose with
 * a rule that lets only an admin sign in as another user.
 */
export class ImpersonationProbeModule extends Module
{
    public register(): void
    {
        // Nothing to bind: the routes' middleware resolves from the dependency map.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        // The container only uses SessionManager as a lookup token, as
        // the Session module's own registration does.
        const sessionManager = await container.resolve(SessionManager as unknown as ServiceConstructor<SessionManager>);

        registerImpersonationProbeRoutes(await container.resolve(Router), sessionManager);
    }
}
