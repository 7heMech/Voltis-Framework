import { Router } from "#voltis/modules/Http/main";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { registerLinkRoutes } from "./Interface/Routes/links.routes";

export class LinksModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // No interface-to-concrete bindings needed; routes register in boot().
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerLinkRoutes(router);
    }
}
