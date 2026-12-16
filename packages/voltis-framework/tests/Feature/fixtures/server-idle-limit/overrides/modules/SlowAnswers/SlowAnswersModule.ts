// Composed over `minimal-app` as `modules/SlowAnswers/SlowAnswersModule.ts`.
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import { registerSlowAnswersRoutes } from "./Interface/Routes/slow-answers.routes";

/**
 * The module whose two routes are slow to answer, for the cases that
 * pin the server's idle limit: how long a connection may carry nothing
 * while a handler works before the server closes it.
 */
export class SlowAnswersModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the routes are plain functions.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        registerSlowAnswersRoutes(await container.resolve(Router));
    }
}
