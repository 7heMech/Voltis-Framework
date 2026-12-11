// Composed over `minimal-app` as `modules/Errands/ErrandsModule.ts`.
import { Router } from "#voltis/modules/Http/main";
import type { EventRegistrar } from "#voltis/modules/Events/main";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { ErrandFiledEvent } from "./Application/Events/ErrandFiledEvent";
import { RecordErrandFiled } from "./Application/Listeners/RecordErrandFiled";
import { ErrandScope } from "./Application/Services/ErrandScope";
import { ErrandWitness } from "./Application/Services/ErrandWitness";
import { registerErrandsRoutes } from "./Interface/Routes/errands.routes";

// The module the queued-jobs feature suite composes into minimal-app,
// whose config/queue.ts defaults to the sync driver: its routes queue
// jobs and dispatch an event a queued listener hears.
export class ErrandsModule extends Module
{
    public register(container: ServiceContainer): void
    {
        container.requestScoped(ErrandScope, ErrandScope);
        container.singleton(ErrandWitness, ErrandWitness);
    }

    public override events(events: EventRegistrar): void
    {
        events.listen(ErrandFiledEvent, RecordErrandFiled);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerErrandsRoutes(router);
    }
}
