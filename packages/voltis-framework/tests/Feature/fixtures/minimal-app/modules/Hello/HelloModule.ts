import { Router } from "#voltis/modules/Http/main";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { HelloService } from "./Application/Services/HelloService";
import { registerHelloRoutes } from "./Interface/Routes/hello.routes";

export class HelloModule extends Module
{
    public register(container: ServiceContainer): void
    {
        container.bind("HelloService", HelloService);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerHelloRoutes(router);
    }
}
