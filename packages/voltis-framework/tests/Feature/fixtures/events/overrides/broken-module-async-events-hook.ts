// Composed over `minimal-app` as `modules/Broken/BrokenModule.ts`.
import { ApplicationEvent, Listener } from "@voltis/modules/Application/main";
import type { EventRegistrar } from "@voltis/modules/Events/main";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";

export class AccountClosedEvent extends ApplicationEvent
{
}

export class NoteClosure extends Listener
{
    public handle(_event: AccountClosedEvent): void
    {
        // Never reached: the boot refuses the hook that registers it.
    }
}

export class BrokenModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind.
    }

    // Asynchronous, so what it registers after its first await would come
    // once the registration window has closed.
    public override async events(events: EventRegistrar): Promise<void>
    {
        await Promise.resolve();
        events.listen(AccountClosedEvent, NoteClosure);
    }
}
