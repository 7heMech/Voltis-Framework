import { describe, expect, test } from "bun:test";

import { ApplicationEvent } from "#voltis/modules/Application/ApplicationEvent";
import { Listener } from "#voltis/modules/Application/Listener";
import { Publisher } from "#voltis/modules/Application/Publisher";
import { Subscriber } from "#voltis/modules/Application/Subscriber";
import { DomainEvent } from "#voltis/modules/Domain/DomainEvent";
import { ListenerRegistrationError } from "#voltis/modules/Events/Errors/ListenerRegistrationError";
import { ListenerRegistryClosedError } from "#voltis/modules/Events/Errors/ListenerRegistryClosedError";
import { EventProtocol } from "#voltis/modules/Events/EventProtocol";
import { ListenerRegistrationWindow } from "#voltis/modules/Events/ListenerRegistrationWindow";
import { ListenerRegistry } from "#voltis/modules/Events/ListenerRegistry";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import type { EventRegistrar } from "#voltis/modules/Events/EventRegistrar";
import type { PublicationRegistrar } from "#voltis/modules/Events/PublicationRegistrar";
import type { SubscriptionRegistrar } from "#voltis/modules/Events/SubscriptionRegistrar";
import type { ListenerConstructor } from "#voltis/modules/Events/Types/ListenerConstructor";
import type { ListenerReference } from "#voltis/modules/Events/Types/ListenerReference";
import type { PublisherConstructor } from "#voltis/modules/Events/Types/PublisherConstructor";
import type { SubscriberConstructor } from "#voltis/modules/Events/Types/SubscriberConstructor";

/**
 * What a module's `events()` hook works with: `listen()`, `subscribe()`
 * and `publish()` in both its forms, each checked as it is made, at
 * boot, and refused with a `ListenerRegistrationError` naming the module
 * — through the registration window the kernel opens, as a boot uses
 * it.
 */

const USERS_MODULE = "modules/Users/UsersModule.ts";
const TEAMS_MODULE = "modules/Teams/TeamsModule.ts";

class UserRegisteredEvent extends ApplicationEvent {}

class PasswordChangedEvent extends ApplicationEvent {}

class OrderPlaced extends DomainEvent {}

class OrderShipped extends DomainEvent {}

class OrderPlacedEvent extends ApplicationEvent
{
    public static from(_event: OrderPlaced): OrderPlacedEvent
    {
        return new OrderPlacedEvent();
    }
}

class OrderShippedEvent extends ApplicationEvent
{
    public static from(_event: OrderShipped): OrderShippedEvent
    {
        return new OrderShippedEvent();
    }
}

class SendWelcomeEmail extends Listener
{
    public handle(_event: UserRegisteredEvent): void {}
}

class CreateDefaultTeam extends Listener
{
    public handle(_event: UserRegisteredEvent): void {}
}

class AccountNotifications extends Subscriber
{
    public static subscribe(events: SubscriptionRegistrar<AccountNotifications>): void
    {
        events.on(UserRegisteredEvent, (notifications, event) => notifications.sendWelcome(event));
        events.on(PasswordChangedEvent, (notifications, event) => notifications.sendSecurityNotice(event));
    }

    public sendWelcome(_event: UserRegisteredEvent): void {}

    public sendSecurityNotice(_event: PasswordChangedEvent): void {}
}

class OrdersPublisher extends Publisher
{
    public static publish(events: PublicationRegistrar): void
    {
        events.publish(OrderPlaced, OrderPlacedEvent);
        events.publish(OrderShipped, OrderShippedEvent);
    }
}

/** A fresh window over a fresh registry, as one boot opens it. */
function openWindow(): { readonly window: ListenerRegistrationWindow; readonly registry: ListenerRegistry }
{
    const registry = new ListenerRegistry();

    return { window: new ListenerRegistrationWindow(registry), registry: registry };
}

/** The refusal a registration makes, read as the error it must be. */
function refusalOf(registration: () => void): ListenerRegistrationError
{
    return FailureCapture.thrown(registration, ListenerRegistrationError);
}

/** Each registration's kind, in the order an event of `eventClass` reaches them. */
function kindsReaching(registry: ListenerRegistry, eventClass: typeof ApplicationEvent | typeof DomainEvent): readonly string[]
{
    return registry.listenersFor(eventClass).map((registration) => registration.kind);
}

describe("EventRegistrar", () => {
    describe("listen()", () => {
        test("registers one listener class, a closure, or an array of either, in the order given", () => {
            const { window, registry } = openWindow();
            const events = window.registrarFor(USERS_MODULE);

            events.listen(UserRegisteredEvent, SendWelcomeEmail);
            events.listen(UserRegisteredEvent, [CreateDefaultTeam, (): undefined => undefined]);

            expect(kindsReaching(registry, UserRegisteredEvent)).toEqual(["listener-class", "listener-class", "closure"]);
            expect(window.listenerClasses()).toEqual([SendWelcomeEmail, CreateDefaultTeam]);
        });

        test("an empty array is refused as no-listeners, naming the module and the event", () => {
            const { window } = openWindow();

            const refusal = refusalOf(() => window.registrarFor(USERS_MODULE).listen(UserRegisteredEvent, []));

            expect(refusal.reason).toBe("no-listeners");
            expect(refusal.moduleLabel).toBe(USERS_MODULE);
            expect(refusal.message).toBe(
                `${USERS_MODULE} made an event registration the event system refuses: listen() was given no listeners ` +
                "for UserRegisteredEvent."
            );
        });

        test("a plain class is refused as not-a-listener rather than taken for a closure that would fail at its first dispatch", () => {
            const { window, registry } = openWindow();

            class SendWelcomeSms
            {
                public handle(_event: UserRegisteredEvent): void {}
            }

            const refusal = refusalOf(() => window.registrarFor(USERS_MODULE).listen(
                UserRegisteredEvent,
                SendWelcomeSms as unknown as ListenerConstructor<UserRegisteredEvent>
            ));

            expect(refusal.reason).toBe("not-a-listener");
            expect(refusal.message).toContain("SendWelcomeSms, registered for UserRegisteredEvent, is not a listener");
            expect(registry.listenersFor(UserRegisteredEvent)).toEqual([]);
        });

        test("a class extending Listener without a handle() method is refused as not-a-listener", () => {
            const { window } = openWindow();

            class ForgotToHandle extends Listener {}

            const refusal = refusalOf(() => window.registrarFor(USERS_MODULE).listen(
                UserRegisteredEvent,
                ForgotToHandle as unknown as ListenerConstructor<UserRegisteredEvent>
            ));

            expect(refusal.reason).toBe("not-a-listener");
        });

        test("a handle() a listener inherits from a class of its own counts, so a listener hierarchy registers", () => {
            const { window, registry } = openWindow();

            class BaseWelcome extends Listener
            {
                public handle(_event: UserRegisteredEvent): void {}
            }

            class LocalisedWelcome extends BaseWelcome {}

            window.registrarFor(USERS_MODULE).listen(UserRegisteredEvent, LocalisedWelcome);

            expect(kindsReaching(registry, UserRegisteredEvent)).toEqual(["listener-class"]);
        });

        test("a class carrying the listener brand is a listener, so one from another copy of the framework is recognised", () => {
            const { window, registry } = openWindow();

            class ListenerFromAnotherCopy
            {
                public static readonly [EventProtocol.LISTENER_BRAND]: true = true;

                public handle(_event: UserRegisteredEvent): void {}
            }

            window.registrarFor(USERS_MODULE).listen(UserRegisteredEvent, ListenerFromAnotherCopy);

            expect(kindsReaching(registry, UserRegisteredEvent)).toEqual(["listener-class"]);
        });

        test("a value that is neither a function nor a listener class — from a JavaScript caller — is refused as not-a-listener", () => {
            const { window } = openWindow();

            for (const notAListener of [{ handle: (): undefined => undefined }, "SendWelcomeEmail", null])
            {
                const refusal = refusalOf(() => window.registrarFor(USERS_MODULE).listen(
                    UserRegisteredEvent,
                    notAListener as unknown as ListenerReference<UserRegisteredEvent>
                ));

                expect(refusal.reason).toBe("not-a-listener");
            }
        });

        test("an arrow function and a function expression are both closures, never mistaken for a class", () => {
            const { window, registry } = openWindow();

            window.registrarFor(USERS_MODULE).listen(UserRegisteredEvent, [
                (): undefined => undefined,
                function sendWelcome(): void {},
            ]);

            expect(kindsReaching(registry, UserRegisteredEvent)).toEqual(["closure", "closure"]);
        });

        test("a refusal in an array registers the listeners before it and none after: each is checked as it is made", () => {
            const { window, registry } = openWindow();

            class NotAListener {}

            refusalOf(() => window.registrarFor(USERS_MODULE).listen(UserRegisteredEvent, [
                SendWelcomeEmail,
                NotAListener as unknown as ListenerConstructor<UserRegisteredEvent>,
                CreateDefaultTeam,
            ]));

            // The boot fails on the refusal, so a half-registered module
            // never serves: what matters is that the refusal is loud.
            expect(window.listenerClasses()).toEqual([SendWelcomeEmail]);
            expect(registry.listenersFor(UserRegisteredEvent)).toHaveLength(1);
        });
    });

    describe("subscribe()", () => {
        test("runs the subscriber's static subscribe() at once, registering each handler it declares, in order", () => {
            const { window, registry } = openWindow();

            window.registrarFor(USERS_MODULE).subscribe(AccountNotifications);

            expect(kindsReaching(registry, UserRegisteredEvent)).toEqual(["subscriber"]);
            expect(kindsReaching(registry, PasswordChangedEvent)).toEqual(["subscriber"]);
            expect(window.listenerClasses()).toEqual([AccountNotifications]);
        });

        test("a plain class with a static subscribe() is refused as not-a-subscriber: the brand is what counts", () => {
            const { window } = openWindow();

            class LooksLikeASubscriber
            {
                public static subscribe(_events: SubscriptionRegistrar<LooksLikeASubscriber>): void {}
            }

            const refusal = refusalOf(() => window.registrarFor(USERS_MODULE).subscribe(
                LooksLikeASubscriber as unknown as SubscriberConstructor
            ));

            expect(refusal.reason).toBe("not-a-subscriber");
            expect(refusal.message).toContain("LooksLikeASubscriber is not a subscriber");
        });

        test("a Subscriber with no static subscribe() is refused as not-a-subscriber", () => {
            const { window } = openWindow();

            class ForgotToSubscribe extends Subscriber {}

            const refusal = refusalOf(() => window.registrarFor(USERS_MODULE).subscribe(
                ForgotToSubscribe as unknown as SubscriberConstructor
            ));

            expect(refusal.reason).toBe("not-a-subscriber");
        });

        test("a subscriber whose subscribe() declares nothing is refused as empty-subscriber, since it would never run", () => {
            const { window } = openWindow();

            class SubscribesToNothing extends Subscriber
            {
                public static subscribe(_events: SubscriptionRegistrar<SubscribesToNothing>): void {}
            }

            const refusal = refusalOf(() => window.registrarFor(USERS_MODULE).subscribe(SubscribesToNothing));

            expect(refusal.reason).toBe("empty-subscriber");
            expect(refusal.message).toContain("SubscribesToNothing's subscribe() declared no handler");
        });

        test("a subscriber subscribed twice — by two modules — is refused as duplicate-subscriber, naming the second", () => {
            const { window } = openWindow();

            window.registrarFor(USERS_MODULE).subscribe(AccountNotifications);

            const refusal = refusalOf(() => window.registrarFor(TEAMS_MODULE).subscribe(AccountNotifications));

            expect(refusal.reason).toBe("duplicate-subscriber");
            expect(refusal.moduleLabel).toBe(TEAMS_MODULE);
        });
    });

    describe("publish()", () => {
        test("the inline form registers the publication under the domain event", () => {
            const { window, registry } = openWindow();

            window.registrarFor(USERS_MODULE).publish(OrderPlaced, OrderPlacedEvent);

            expect(kindsReaching(registry, OrderPlaced)).toEqual(["publication"]);
        });

        test("a publisher registers every publication its static publish() declares, and is never itself a listener class", () => {
            const { window, registry } = openWindow();

            window.registrarFor(USERS_MODULE).publish(OrdersPublisher);

            expect(kindsReaching(registry, OrderPlaced)).toEqual(["publication"]);
            expect(kindsReaching(registry, OrderShipped)).toEqual(["publication"]);
            expect(window.listenerClasses()).toEqual([]);
        });

        test("the same publication made inline and through a publisher is refused as duplicate-publication, across the two forms", () => {
            const { window } = openWindow();

            window.registrarFor(USERS_MODULE).publish(OrderPlaced, OrderPlacedEvent);

            const refusal = refusalOf(() => window.registrarFor(USERS_MODULE).publish(OrdersPublisher));

            expect(refusal.reason).toBe("duplicate-publication");
            expect(refusal.message).toContain("OrderPlaced is already published as OrderPlacedEvent, inline or through a publisher");
        });

        test("a plain class with a static publish() is refused as not-a-publisher", () => {
            const { window } = openWindow();

            class LooksLikeAPublisher
            {
                public static publish(_events: PublicationRegistrar): void {}
            }

            const refusal = refusalOf(() => window.registrarFor(USERS_MODULE).publish(LooksLikeAPublisher as unknown as PublisherConstructor));

            expect(refusal.reason).toBe("not-a-publisher");
            expect(refusal.message).toContain("LooksLikeAPublisher is not a publisher");
        });

        test("a Publisher with no static publish() is refused as not-a-publisher", () => {
            const { window } = openWindow();

            class ForgotToPublish extends Publisher {}

            const refusal = refusalOf(() => window.registrarFor(USERS_MODULE).publish(ForgotToPublish as unknown as PublisherConstructor));

            expect(refusal.reason).toBe("not-a-publisher");
        });

        test("a publisher whose publish() declares nothing is refused as empty-publisher", () => {
            const { window } = openWindow();

            class PublishesNothing extends Publisher
            {
                public static publish(_events: PublicationRegistrar): void {}
            }

            const refusal = refusalOf(() => window.registrarFor(USERS_MODULE).publish(PublishesNothing));

            expect(refusal.reason).toBe("empty-publisher");
            expect(refusal.message).toContain("PublishesNothing's publish() declared nothing");
        });

        test("a publisher registered twice is refused as duplicate-publisher, before its publish() runs again", () => {
            const { window } = openWindow();

            window.registrarFor(USERS_MODULE).publish(OrdersPublisher);

            const refusal = refusalOf(() => window.registrarFor(TEAMS_MODULE).publish(OrdersPublisher));

            // duplicate-publisher, not duplicate-publication: the claim is
            // refused before the publisher's publications are made again.
            expect(refusal.reason).toBe("duplicate-publisher");
        });
    });

    describe("the registration window", () => {
        test("a registrar kept and called after the window closes is refused, naming its module", () => {
            const { window } = openWindow();
            const keptRegistrar: EventRegistrar = window.registrarFor(USERS_MODULE);

            window.close();

            const refusal = FailureCapture.thrown(() => keptRegistrar.listen(UserRegisteredEvent, SendWelcomeEmail), ListenerRegistryClosedError);

            expect(refusal.moduleLabel).toBe(USERS_MODULE);
            expect(refusal.message).toContain("registered a listener after the registration window closed");
        });

        test("the window built withoutDispatcher() hands out registrars that refuse every registration with no-event-dispatcher", () => {
            const window = ListenerRegistrationWindow.withoutDispatcher();
            const events = window.registrarFor(USERS_MODULE);

            expect(refusalOf(() => events.listen(UserRegisteredEvent, SendWelcomeEmail)).reason).toBe("no-event-dispatcher");
            expect(refusalOf(() => events.listen(UserRegisteredEvent, () => undefined)).reason).toBe("no-event-dispatcher");
            expect(refusalOf(() => events.subscribe(AccountNotifications)).reason).toBe("no-event-dispatcher");
            expect(refusalOf(() => events.publish(OrderPlaced, OrderPlacedEvent)).reason).toBe("no-event-dispatcher");
            expect(refusalOf(() => events.publish(OrdersPublisher)).reason).toBe("no-event-dispatcher");
            expect(window.listenerClasses()).toEqual([]);
        });

        test("a registrar's refusals name the module it was built for, whichever module registered first", () => {
            const { window } = openWindow();

            window.registrarFor(USERS_MODULE).listen(UserRegisteredEvent, SendWelcomeEmail);

            const refusal = refusalOf(() => window.registrarFor(TEAMS_MODULE).listen(UserRegisteredEvent, SendWelcomeEmail));

            expect(refusal.reason).toBe("duplicate-listener");
            expect(refusal.message.startsWith(`${TEAMS_MODULE} made an event registration`)).toBe(true);
        });
    });
});
