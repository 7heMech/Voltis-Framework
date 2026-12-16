// Composed over `minimal-app` as `modules/LateConfigure/LateConfigureModule.ts`.
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import { TimerConfigureCall } from "./Application/Services/TimerConfigureCall";
import { registerLateConfigureRoutes } from "./Interface/Routes/late-configure.routes";

/**
 * The module whose code calls `Auth.configure()` once the app has
 * booted, from each place app code runs then: a route's handler, a
 * command's `handle()` and a timer armed in this module's `boot()`. A
 * suite composes it alone, for an app that configured nothing, or with
 * the `Users` module, for an app that configured auth at boot.
 */
export class LateConfigureModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the command and the routes need no services.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        TimerConfigureCall.armAtBoot();
        registerLateConfigureRoutes(await container.resolve(Router));
    }
}
