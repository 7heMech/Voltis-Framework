// Composed over `live-app` as `modules/Registration/RegistrationModule.ts`.
import { Router } from "#voltis/modules/Http/main";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { registerRegistrationRoutes } from "./Interface/Routes/registration.routes";

// The module the validation channel cases compose into the live app:
// a form-request route and an auto-discovered console command, both
// validating through the unique() and exists() database rules.
export class RegistrationModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind — the module exists for its route and its
        // auto-discovered console command.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerRegistrationRoutes(router);
    }
}
