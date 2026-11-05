// Composed over `minimal-app` as `modules/Broken/BrokenModule.ts`.
import { ApplicationEvent, Subscriber } from "@voltis/modules/Application/main";
import type { EventRegistrar, SubscriptionRegistrar } from "@voltis/modules/Events/main";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";

export interface MailerContract
{
    send(): void;
}

export class AccountClosedEvent extends ApplicationEvent
{
}

// A subscriber whose contract no module binds.
export class ClosureNotifications extends Subscriber
{
    public constructor(private readonly mailer: MailerContract)
    {
        super();
    }

    public static subscribe(events: SubscriptionRegistrar<ClosureNotifications>): void
    {
        events.on(AccountClosedEvent, (notifications) => notifications.mailer.send());
    }
}

export class BrokenModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // The contract ClosureNotifications needs is never bound.
    }

    public override events(events: EventRegistrar): void
    {
        events.subscribe(ClosureNotifications);
    }
}
