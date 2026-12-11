// Composed over `minimal-app` as `modules/Lifecycle/LifecycleModule.ts`.
import { Router } from "#voltis/modules/Http/main";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { RequestScopeToken } from "./Application/Services/RequestScopeToken";
import { Scope } from "./Interface/Facades/Scope";
import { registerLifecycleRoutes } from "./Interface/Routes/lifecycle.routes";

export class LifecycleModule extends Module
{
    public register(container: ServiceContainer): void
    {
        // Request-scoped: one instance (and thus one generated token) per
        // request-scoped store, so each HTTP request sees its own token.
        container.requestScoped(RequestScopeToken, RequestScopeToken);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerLifecycleRoutes(router);

        // The request-scoped facade's recipe: reads resolve per request
        // through the active request scope.
        Scope.bind(RequestScopeToken, container);
    }
}
