// Composed over `minimal-app` as `modules/Mailing/MailingModule.ts`.
import { ApplicationEvent, Listener } from "@voltis/modules/Application/main";
import type { EventRegistrar } from "@voltis/modules/Events/main";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";

export interface MailerContract
{
    send(): void;
}

export class SilentMailer implements MailerContract
{
    public send(): void
    {
        // Sends nothing: the scenario is about when it is bound.
    }
}

export class AccountClosedEvent extends ApplicationEvent
{
}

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

// The same listener, its contract bound in register(), in time for the
// boot's check of what it depends on.
export class MailingModule extends Module
{
    public register(container: ServiceContainer): void
    {
        container.bind("MailerContract", SilentMailer);
    }

    public override events(events: EventRegistrar): void
    {
        events.listen(AccountClosedEvent, MailClosure);
    }
}
