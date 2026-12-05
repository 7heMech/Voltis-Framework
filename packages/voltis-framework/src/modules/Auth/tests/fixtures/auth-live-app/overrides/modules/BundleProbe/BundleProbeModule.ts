// Composed over `queue-live-app` as `modules/BundleProbe/BundleProbeModule.ts`.
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { registerBundleProbeRoutes } from "./Interface/Routes/bundle-probe.routes";

/**
 * The module the minified build's live cases add to the auth live app.
 * Those cases run the main auth flows from the app's minified bundle,
 * and the routes `AuthProbe` gives stop short of a reset, a change of
 * address and signing in as another user. It registers routes for those
 * at boot, in the web group `AuthProbe` sets up, and binds nothing.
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
