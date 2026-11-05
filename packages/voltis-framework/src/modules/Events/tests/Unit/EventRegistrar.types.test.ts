import { describe, expect, test } from "bun:test";

import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import { Listener } from "@voltis/modules/Application/Listener";
import { Publisher } from "@voltis/modules/Application/Publisher";
import { Subscriber } from "@voltis/modules/Application/Subscriber";
import { DomainEvent } from "@voltis/modules/Domain/DomainEvent";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import type { PublicationRegistrar } from "@voltis/modules/Events/PublicationRegistrar";
import type { SubscriptionRegistrar } from "@voltis/modules/Events/SubscriptionRegistrar";

/**
 * How registrations are typed: a closure's event is the class it is
 * registered for, a listener class must handle that event, a
 * subscriber's handler receives the subscriber and the event, and a
 * publication's target must build itself from that domain event.
 * TypeScript compares classes by shape, so every event here carries a
 * field of its own — two events with the same fields are
 * interchangeable at compile time, though never at run time.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

class UserRegisteredEvent extends ApplicationEvent
{
    public constructor(public readonly userId: number)
    {
        super();
    }
}

class PasswordChangedEvent extends ApplicationEvent
{
    public constructor(public readonly passwordChangedAt: string)
    {
        super();
    }
}

class OrderPlaced extends DomainEvent
{
    public constructor(public readonly orderId: string)
    {
        super();
    }
}

class OrderShipped extends DomainEvent
{
    public constructor(public readonly trackingNumber: string)
    {
        super();
    }
}

class OrderPlacedEvent extends ApplicationEvent
{
    public constructor(public readonly orderId: string)
    {
        super();
    }

    public static from(event: OrderPlaced): OrderPlacedEvent
    {
        return new OrderPlacedEvent(event.orderId);
    }
}

class OrderPlacedWithoutFrom extends ApplicationEvent
{
    public readonly orderId: string = "";
}

class SendWelcomeEmail extends Listener
{
    public handle(_event: UserRegisteredEvent): void {}
}

class SendSecurityNotice extends Listener
{
    public handle(_event: PasswordChangedEvent): void {}
}

class AccountNotifications extends Subscriber
{
    public static subscribe(events: SubscriptionRegistrar<AccountNotifications>): void
    {
        events.on(UserRegisteredEvent, (notifications, event) =>
        {
            const subscriberTyped: AccountNotifications = notifications;
            const eventTyped: UserRegisteredEvent = event;

            void [subscriberTyped, eventTyped];
        });

        // @ts-expect-error — the handler for a password change cannot take a registration
        events.on(PasswordChangedEvent, (notifications, event) => notifications.sendWelcome(event));

        // @ts-expect-error — the method a handler calls must exist on the subscriber
        events.on(UserRegisteredEvent, (notifications, event) => notifications.sendWelcomeLetter(event));
    }

    public sendWelcome(_event: UserRegisteredEvent): void {}
}

function listenTyping(events: EventRegistrar): void
{
    events.listen(UserRegisteredEvent, (event) =>
    {
        const userId: number = event.userId;

        void userId;
    });

    events.listen(UserRegisteredEvent, [SendWelcomeEmail, (event) => void event.userId]);

    // @ts-expect-error — a listener handling a password change cannot be registered for a registration
    events.listen(UserRegisteredEvent, SendSecurityNotice);

    // @ts-expect-error — in an array as well
    events.listen(UserRegisteredEvent, [SendWelcomeEmail, SendSecurityNotice]);

    // @ts-expect-error — a closure's event is the class it is registered for, which has no passwordChangedAt
    events.listen(UserRegisteredEvent, (event) => void event.passwordChangedAt);
}

function publishTyping(events: EventRegistrar): void
{
    events.publish(OrderPlaced, OrderPlacedEvent);

    // @ts-expect-error — OrderPlacedEvent's from() takes an OrderPlaced, not an OrderShipped
    events.publish(OrderShipped, OrderPlacedEvent);

    // @ts-expect-error — a target with no static from() cannot publish a domain event
    events.publish(OrderPlaced, OrderPlacedWithoutFrom);
}

function publisherRegistrarTyping(events: PublicationRegistrar): void
{
    events.publish(OrderPlaced, OrderPlacedEvent);

    // @ts-expect-error — a publisher's publish() is typed as the inline form is
    events.publish(OrderShipped, OrderPlacedEvent);
}

class OrdersPublisher extends Publisher
{
    public static publish(events: PublicationRegistrar): void
    {
        events.publish(OrderPlaced, OrderPlacedEvent);
    }
}

function publisherTyping(events: EventRegistrar): void
{
    events.publish(OrdersPublisher);
    events.subscribe(AccountNotifications);

    // @ts-expect-error — a class with no static publish() is no publisher
    events.publish(SendWelcomeEmail);

    // @ts-expect-error — a class with no static subscribe() is no subscriber
    events.subscribe(SendWelcomeEmail);
}

describe("the registration surface's typing", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded.
        expect([typeof listenTyping, typeof publishTyping, typeof publisherRegistrarTyping, typeof publisherTyping, typeof AccountNotifications.subscribe])
            .toEqual(["function", "function", "function", "function", "function"]);
    });
});
