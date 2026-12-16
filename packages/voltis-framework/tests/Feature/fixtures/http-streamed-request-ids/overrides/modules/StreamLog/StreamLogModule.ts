// Composed over `minimal-app` as `modules/StreamLog/StreamLogModule.ts`.
import { Router } from "#voltis/modules/Http/main";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { registerStreamLogRoutes } from "./Interface/Routes/stream-log.routes";

// A module whose streamed response logs from inside its producer, which
// runs after the handler has returned, registered from boot() as a
// userland module's routes are.
export class StreamLogModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the route is a closure.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerStreamLogRoutes(router);
    }
}
