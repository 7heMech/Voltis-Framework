// Composed over `minimal-app` as `modules/Broken/BrokenModule.ts`.
import { ApplicationEvent, Listener } from "@voltis/modules/Application/main";
import type { EventRegistrar } from "@voltis/modules/Events/main";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";

export interface MailerContract
{
    send(): void;
}

export class AccountClosedEvent extends ApplicationEvent
{
}

// A listener whose contract no module binds.
export class MailClosure extends Listener
{
    public constructor(private readonly mailer: MailerContract)
    {
        super();
    }

    public handle(_event: AccountClosedEvent): void
    {
        this.mailer.send();
    }
}

export class BrokenModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // The contract MailClosure needs is never bound.
    }

    public override events(events: EventRegistrar): void
    {
        events.listen(AccountClosedEvent, MailClosure);
    }
}
