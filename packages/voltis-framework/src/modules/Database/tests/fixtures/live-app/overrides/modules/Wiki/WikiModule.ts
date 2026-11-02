// Composed over `live-app` as `modules/Wiki/WikiModule.ts`.
import { Router } from "@voltis/modules/Http/main";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { RecentPages } from "./Application/Services/RecentPages";
import { WikiServiceProvider } from "./Infrastructure/Providers/WikiServiceProvider";
import { registerWikiRoutes } from "./Interface/Routes/wiki.routes";

// The module the ORM's assembled cases compose into the live app: an
// aggregate repository behind its contract, a table repository a
// controller uses directly, action and query handlers, and console
// commands a route calls in-process.
export class WikiModule extends Module
{
    public register(container: ServiceContainer): void
    {
        this.registerServiceProviders(container, [WikiServiceProvider]);

        // One RecentPages for the whole process, so it outlives the
        // requests whose pages it keeps.
        container.singleton(RecentPages, RecentPages);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        await this.bootServiceProviders(container);

        const router = await container.resolve(Router);
        registerWikiRoutes(router);
    }
}
