import { describe, expect, test } from "bun:test";

import { ApplicationEvent } from "#voltis/modules/Application/ApplicationEvent";
import { Listener } from "#voltis/modules/Application/Listener";
import { Publisher } from "#voltis/modules/Application/Publisher";
import { Subscriber } from "#voltis/modules/Application/Subscriber";
import { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";
import { EventProtocol } from "#voltis/modules/Events/EventProtocol";
import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";

/**
 * The application layer's event bases, as the Events module recognises
 * them: by brands their subclasses inherit, never by `instanceof`, so a
 * class from another copy of the framework is recognised too. An
 * application event is an event that `dispatch()` accepts; a listener,
 * a subscriber and a publisher are told apart by their own brands. Each
 * base names itself with a `displayName` of its own, which a subclass
 * never inherits as its name.
 */

class UserRegisteredEvent extends ApplicationEvent {}

class SendWelcomeEmail extends Listener
{
    public handle(_event: UserRegisteredEvent): void {}
}

class AccountNotifications extends Subscriber {}

class AccountsPublisher extends Publisher {}

describe("the application layer's event bases", () => {
    test("an application event is an event, released by no commit, so dispatch() accepts it", () => {
        const event = new UserRegisteredEvent();

        expect(event).toBeInstanceOf(DispatchableEvent);
        expect(EventProtocol.isEventClass(UserRegisteredEvent)).toBe(true);
        expect(EventProtocol.isEvent(event)).toBe(true);
        expect(EventProtocol.isReleasedByCommit(UserRegisteredEvent)).toBe(false);
    });

    test("every application event is stamped as it is created: its own UUIDv7 eventId, and the instant it occurred", () => {
        const first = new UserRegisteredEvent();
        const second = new UserRegisteredEvent();

        expect(first.eventId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(first.eventId).not.toBe(second.eventId);
        expect(first.occurredAt.isBefore(second.occurredAt) || first.occurredAt.equals(second.occurredAt)).toBe(true);
    });

    test("a listener, a subscriber and a publisher each carry their own brand, and only their own, which their subclasses inherit", () => {
        const brandsOf = (value: unknown): readonly boolean[] => [
            EventProtocol.isListenerClass(value),
            EventProtocol.isSubscriberClass(value),
            EventProtocol.isPublisherClass(value),
            EventProtocol.isEventClass(value),
        ];

        expect(brandsOf(SendWelcomeEmail)).toEqual([true, false, false, false]);
        expect(brandsOf(AccountNotifications)).toEqual([false, true, false, false]);
        expect(brandsOf(AccountsPublisher)).toEqual([false, false, true, false]);
        expect(brandsOf(class PlainClass {})).toEqual([false, false, false, false]);
    });

    test("each base declares its own displayName, and a subclass without one is named by its own class, never its base's", () => {
        expect([ApplicationEvent, Listener, Subscriber, Publisher].map((baseClass) => Object.hasOwn(baseClass, "displayName"))).toEqual([true, true, true, true]);
        expect([ApplicationEvent.displayName, Listener.displayName, Subscriber.displayName, Publisher.displayName])
            .toEqual(["ApplicationEvent", "Listener", "Subscriber", "Publisher"]);
        expect([readConstructorName(SendWelcomeEmail), readConstructorName(UserRegisteredEvent)]).toEqual(["SendWelcomeEmail", "UserRegisteredEvent"]);
    });

    test("a listener runs inside the dispatch unless it declares queued, and the base leaves every delivery option to config/queue.ts", () => {
        class DigestListener extends Listener
        {
            public static override queued = true;
        }

        class InlineListener extends Listener
        {
            public static override queued = false;
        }

        for (const optionName of ["queue", "connection", "maxAttempts", "timeout", "backoff", "delay"])
        {
            // A timeout of null means no limit, so a base declaring null
            // would end every delivery's timeout; undefined leaves it to config.
            expect(Reflect.get(Listener, optionName)).toBeUndefined();
            expect(Reflect.get(SendWelcomeEmail, optionName)).toBeUndefined();
        }

        expect([SendWelcomeEmail, DigestListener, InlineListener].map((listenerClass) => EventProtocol.isQueuedListener(listenerClass)))
            .toEqual([false, true, false]);
    });

    test("a listener has no failed() hook: when a queued delivery fails for the last time, nothing of the listener's runs", () => {
        expect("failed" in Listener.prototype).toBe(false);
        expect("failed" in SendWelcomeEmail.prototype).toBe(false);
    });

    test("a publisher is declaration only: the base gives it nothing to call", () => {
        const memberNames = Object.getOwnPropertyNames(Publisher.prototype).filter((name) => name !== "constructor");

        expect(memberNames).toEqual([]);
    });
});
