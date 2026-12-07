// Composed over `queue-live-app` as `modules/BundleProbe/BundleProbeModule.ts`.
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { registerBundleProbeRoutes } from "./Interface/Routes/bundle-probe.routes";

/**
 * The module the minified build's live cases add to the auth live app.
 * Those cases run the main auth flows from the app's minified bundle
 * through `AuthProbe`'s routes, show read-only mode finds its mark by
 * the class itself, and show the bundle's container finds auth's
 * services by the type names the Auth module registered them under, so
 * they need two routes of their own: a write carrying
 * `ReadOnlyMarkLookalikeMiddleware`, a middleware that shares only the
 * mark's readable name, and a page whose controller,
 * `AuthServicesController`, takes the four services through its
 * constructor. It registers both at boot, the write in the groups
 * `AuthProbe` sets up, and binds nothing.
 */
export class BundleProbeModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the routes are registered at boot.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        registerBundleProbeRoutes(await container.resolve(Router));
    }
}
