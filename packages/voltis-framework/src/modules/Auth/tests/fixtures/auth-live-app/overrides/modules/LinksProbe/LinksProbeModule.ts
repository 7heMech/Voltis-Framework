// Composed over `queue-live-app` as `modules/LinksProbe/LinksProbeModule.ts`.
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { registerLinksProbeRoutes } from "./Interface/Routes/links-probe.routes";

/**
 * A second module of the auth live fixture, for the live cases of the
 * mailed links, the verification codes and the change of email address.
 * Those cases drive each flow over a real socket, and `AuthProbe`'s
 * routes reach only sign-up, sign-in, sign-out and the request for a
 * reset link, so this module registers a route for every other call
 * they make. Everything else is `AuthProbe`'s: the web and auth groups,
 * `Auth.configure()` and the recorder of auth events.
 */
export class LinksProbeModule extends Module
{
    public register(): void
    {
        // Nothing to bind: the routes call the framework's facades and `context.auth`.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        registerLinksProbeRoutes(await container.resolve(Router));
    }
}
