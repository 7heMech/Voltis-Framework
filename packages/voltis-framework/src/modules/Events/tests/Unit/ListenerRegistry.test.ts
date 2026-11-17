import { describe, expect, test } from "bun:test";

import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import { Listener } from "@voltis/modules/Application/Listener";
import { DomainEvent } from "@voltis/modules/Domain/DomainEvent";
import { ListenerRegistrationError } from "@voltis/modules/Events/Errors/ListenerRegistrationError";
import { ListenerRegistryClosedError } from "@voltis/modules/Events/Errors/ListenerRegistryClosedError";
import { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import { ListenerRegistry } from "@voltis/modules/Events/ListenerRegistry";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import type { ListenerRegistration } from "@voltis/modules/Events/Types/ListenerRegistration";
import type { PublishableEventClass } from "@voltis/modules/Events/Types/PublishableEventClass";
import type { QueuedListenerQueue } from "@voltis/modules/Events/Types/QueuedListenerQueue";
import type { RegistrationOrigin } from "@voltis/modules/Events/Types/RegistrationOrigin";

/**
 * The registry every event's listeners are read from: what an event of
 * a class reaches, in the order it reaches it, while registration is
 * open and once it has closed for good; the refusals that keep a
 * registration from being added twice or under the wrong kind of class;
 * a queued listener, held with the queue its deliveries go through, and
 * the checks it passes as it is registered; and the classes boot-time
 * graph validation walks.
 */

abstract class AccountEvent extends ApplicationEvent {}

class UserRegisteredEvent extends AccountEvent {}

class PasswordChangedEvent extends AccountEvent {}

class OrderPlaced extends DomainEvent {}

class OrderPlacedEvent extends ApplicationEvent
{
    public static from(_event: OrderPlaced): OrderPlacedEvent
    {
        return new OrderPlacedEvent();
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

class AccountNotifications {}

class OrdersPublisher {}

class QueuedWelcomeEmail extends Listener
{
    public static override readonly queued: boolean = true;

    public handle(_event: UserRegisteredEvent): void {}
}

class QueuedOrderAudit extends Listener
{
    public static override readonly queued: boolean = true;

    public handle(_event: OrderPlaced): void {}
}

const ORIGIN: RegistrationOrigin = { moduleLabel: "modules/Users/UsersModule.ts", position: 1 };

/** A queue standing in for the Queue module's, recording the listeners it was asked about. */
type RecordingListenerQueue = {
    readonly queue: QueuedListenerQueue;
    readonly listenersAskedAbout: unknown[];
};

/** A queue that accepts every listener it is asked about, or refuses each with `refusal` when given one. */
function recordingListenerQueue(refusal?: unknown): RecordingListenerQueue
{
    const listenersAskedAbout: unknown[] = [];

    return {
        listenersAskedAbout: listenersAskedAbout,
        queue: {
            requireQueueableListener: function(listenerClass: unknown): void
            {
                listenersAskedAbout.push(listenerClass);

                if (refusal !== undefined)
                {
                    throw refusal;
                }
            },
            requireQueueableEvent: function(): void
            {
                // Never asked: the registry checks listeners as they are registered, never events.
            },
            push: async function(): Promise<void>
            {
                // Never asked: the registry queues nothing.
            },
        },
    };
}

/** A closure recording that it ran under `label`, for the order cases. */
function closureNamed(label: string, ran: string[]): (event: unknown) => void
{
    return () =>
    {
        ran.push(label);
    };
}

/** What each registration is, by kind, for the order assertions. */
function describeRegistrations(registrations: readonly ListenerRegistration[]): readonly string[]
{
    return registrations.map((registration) =>
    {
        switch (registration.kind)
        {
            case "listener-class":
                return `class:${registration.listenerClass.name}`;
            case "queued-listener":
                return `queued:${registration.listenerClass.name}`;
            case "closure":
                return `closure@${registration.eventClass.name}`;
            case "subscriber":
                return `subscriber:${registration.subscriberClass.name}`;
            case "publication":
                return `publication:${registration.targetClass.name}`;
        }
    });
}

describe("ListenerRegistry", () => {
    describe("what an event reaches, in order", () => {
        test("an event reaches its own class's registrations first, then each ancestor's up to the root", () => {
            const registry = new ListenerRegistry();
            const ran: string[] = [];

            registry.addClosure(ApplicationEvent, closureNamed("application", ran), ORIGIN);
            registry.addClosure(AccountEvent, closureNamed("account", ran), ORIGIN);
            registry.addClosure(UserRegisteredEvent, closureNamed("user-registered", ran), ORIGIN);
            registry.close();

            // Registered root first, read own class first: the walk, not the
            // registration order, decides which class's listeners come first.
            expect(describeRegistrations(registry.listenersFor(UserRegisteredEvent))).toEqual([
                "closure@UserRegisteredEvent",
                "closure@AccountEvent",
                "closure@ApplicationEvent",
            ]);
        });

        test("within one class, registrations run in the order they were made, whatever their kind", () => {
            const registry = new ListenerRegistry();

            registry.addListenerClass(UserRegisteredEvent, SendWelcomeEmail, ORIGIN);
            registry.addClosure(UserRegisteredEvent, () => undefined, ORIGIN);
            registry.addListenerClass(UserRegisteredEvent, CreateDefaultTeam, ORIGIN);
            registry.close();

            expect(describeRegistrations(registry.listenersFor(UserRegisteredEvent))).toEqual([
                "class:SendWelcomeEmail",
                "closure@UserRegisteredEvent",
                "class:CreateDefaultTeam",
            ]);
        });

        test("a sibling class's registrations are never reached — the walk goes up, never across", () => {
            const registry = new ListenerRegistry();

            registry.addClosure(PasswordChangedEvent, () => undefined, ORIGIN);
            registry.close();

            expect(registry.listenersFor(UserRegisteredEvent)).toEqual([]);
            expect(registry.hasListeners(UserRegisteredEvent)).toBe(false);
            expect(registry.hasListeners(PasswordChangedEvent)).toBe(true);
        });

        test("hasListeners() counts an ancestor's listener, so an event with only a base-class listener reaches it", () => {
            const registry = new ListenerRegistry();

            registry.addClosure(AccountEvent, () => undefined, ORIGIN);
            registry.close();

            expect(registry.hasListeners(UserRegisteredEvent)).toBe(true);
            expect(registry.hasListeners(OrderPlacedEvent)).toBe(false);
        });

        test("two registrations of the same closure are two listeners: closures are never refused as duplicates", () => {
            const registry = new ListenerRegistry();
            const closure = (): undefined => undefined;

            registry.addClosure(UserRegisteredEvent, closure, ORIGIN);
            registry.addClosure(UserRegisteredEvent, closure, ORIGIN);
            registry.close();

            expect(registry.listenersFor(UserRegisteredEvent)).toHaveLength(2);
        });
    });

    describe("the window", () => {
        test("while open, every answer is worked out afresh, so a registration made after a read still counts", () => {
            const registry = new ListenerRegistry();

            registry.addClosure(UserRegisteredEvent, () => undefined, ORIGIN);
            expect(registry.listenersFor(UserRegisteredEvent)).toHaveLength(1);

            registry.addClosure(UserRegisteredEvent, () => undefined, ORIGIN);
            expect(registry.listenersFor(UserRegisteredEvent)).toHaveLength(2);
        });

        test("once closed, an event class's answer is worked out once and the same list is handed back after", () => {
            const registry = new ListenerRegistry();

            registry.addClosure(UserRegisteredEvent, () => undefined, ORIGIN);
            registry.close();

            expect(registry.listenersFor(UserRegisteredEvent)).toBe(registry.listenersFor(UserRegisteredEvent));
        });

        test("isOpen says whether registrations are still accepted", () => {
            const registry = new ListenerRegistry();

            expect(registry.isOpen).toBe(true);

            registry.close();

            expect(registry.isOpen).toBe(false);
        });

        test("every kind of registration is refused once closed, naming the module, and nothing is added", () => {
            const registry = new ListenerRegistry();

            registry.close();

            const attempts: readonly (readonly [string, () => void])[] = [
                ["a listener class", () => registry.addListenerClass(UserRegisteredEvent, SendWelcomeEmail, ORIGIN)],
                ["a closure", () => registry.addClosure(UserRegisteredEvent, () => undefined, ORIGIN)],
                ["a subscriber", () => registry.claimSubscriber(AccountNotifications, ORIGIN)],
                ["a subscriber handler", () => registry.addSubscriberHandler(UserRegisteredEvent, AccountNotifications, () => undefined, ORIGIN)],
                ["a publisher", () => registry.claimPublisher(OrdersPublisher, ORIGIN)],
                ["a publication", () => registry.addPublication(OrderPlaced, OrderPlacedEvent, ORIGIN)],
            ];

            for (const [, attempt] of attempts)
            {
                const refusal = FailureCapture.thrown(attempt, ListenerRegistryClosedError);

                expect(refusal.moduleLabel).toBe("modules/Users/UsersModule.ts");
            }

            expect(registry.listenersFor(UserRegisteredEvent)).toEqual([]);
            expect(registry.listenersFor(OrderPlaced)).toEqual([]);
        });

        test("a registry built withoutDispatcher() refuses every registration with no-event-dispatcher, never the closed-window refusal", () => {
            const registry = ListenerRegistry.withoutDispatcher();

            const refusal = FailureCapture.thrown(
                () => registry.addListenerClass(UserRegisteredEvent, SendWelcomeEmail, ORIGIN),
                ListenerRegistrationError
            );

            expect(refusal.reason).toBe("no-event-dispatcher");
            expect(refusal.message).toContain("booted without the Events framework module");
            expect(FailureCapture.thrown(() => registry.claimSubscriber(AccountNotifications, ORIGIN), ListenerRegistrationError).reason)
                .toBe("no-event-dispatcher");
            expect(FailureCapture.thrown(() => registry.addPublication(OrderPlaced, OrderPlacedEvent, ORIGIN), ListenerRegistrationError).reason)
                .toBe("no-event-dispatcher");
        });
    });

    describe("the refusals, each before anything is added", () => {
        test("a class that is not an event is refused as not-an-event, whatever the registration", () => {
            const registry = new ListenerRegistry();
            const notAnEvent = class NotAnEvent {} as unknown as typeof UserRegisteredEvent;

            for (const attempt of [
                () => registry.addListenerClass(notAnEvent, SendWelcomeEmail, ORIGIN),
                () => registry.addClosure(notAnEvent, () => undefined, ORIGIN),
                () => registry.addSubscriberHandler(notAnEvent, AccountNotifications, () => undefined, ORIGIN),
                () => registry.addPublication(notAnEvent as unknown as typeof OrderPlaced, OrderPlacedEvent, ORIGIN),
            ])
            {
                const refusal = FailureCapture.thrown(attempt, ListenerRegistrationError);

                expect(refusal.reason).toBe("not-an-event");
                expect(refusal.message).toContain("NotAnEvent is not an event class");
            }
        });

        test("the same listener class twice for one event class is refused as duplicate-listener, keeping the first", () => {
            const registry = new ListenerRegistry();

            registry.addListenerClass(UserRegisteredEvent, SendWelcomeEmail, ORIGIN);

            const refusal = FailureCapture.thrown(
                () => registry.addListenerClass(UserRegisteredEvent, SendWelcomeEmail, { moduleLabel: "modules/Teams/TeamsModule.ts", position: 4 }),
                ListenerRegistrationError
            );

            expect(refusal.reason).toBe("duplicate-listener");
            expect(refusal.moduleLabel).toBe("modules/Teams/TeamsModule.ts");
            expect(refusal.message).toContain("SendWelcomeEmail is already registered for UserRegisteredEvent");
            expect(registry.listenersFor(UserRegisteredEvent)).toHaveLength(1);
        });

        test("the same listener class for a base class and a subclass is two registrations: the duplicate check is per event class", () => {
            const registry = new ListenerRegistry();

            registry.addListenerClass(AccountEvent, SendWelcomeEmail, ORIGIN);
            registry.addListenerClass(UserRegisteredEvent, SendWelcomeEmail, ORIGIN);
            registry.close();

            expect(registry.listenersFor(UserRegisteredEvent)).toHaveLength(2);
        });

        test("a subscriber claimed twice is refused as duplicate-subscriber", () => {
            const registry = new ListenerRegistry();

            registry.claimSubscriber(AccountNotifications, ORIGIN);

            const refusal = FailureCapture.thrown(() => registry.claimSubscriber(AccountNotifications, ORIGIN), ListenerRegistrationError);

            expect(refusal.reason).toBe("duplicate-subscriber");
            expect(refusal.message).toContain("AccountNotifications is already subscribed");
        });

        test("a publisher claimed twice is refused as duplicate-publisher", () => {
            const registry = new ListenerRegistry();

            registry.claimPublisher(OrdersPublisher, ORIGIN);

            const refusal = FailureCapture.thrown(() => registry.claimPublisher(OrdersPublisher, ORIGIN), ListenerRegistrationError);

            expect(refusal.reason).toBe("duplicate-publisher");
            expect(refusal.message).toContain("OrdersPublisher is already registered");
        });

        test("a publication whose source is an application event is refused as not-a-domain-event", () => {
            const registry = new ListenerRegistry();

            const refusal = FailureCapture.thrown(
                () => registry.addPublication(UserRegisteredEvent as unknown as typeof OrderPlaced, OrderPlacedEvent, ORIGIN),
                ListenerRegistrationError
            );

            expect(refusal.reason).toBe("not-a-domain-event");
            expect(refusal.message).toContain("UserRegisteredEvent is not a domain event");
        });

        test("a publication target that is a domain event, has no static from(), or is no event at all is refused as invalid-publication-target", () => {
            const registry = new ListenerRegistry();

            class OrderShipped extends DomainEvent
            {
                public static from(_event: OrderPlaced): OrderShipped
                {
                    return new OrderShipped();
                }
            }

            class OrderPlacedWithoutFrom extends ApplicationEvent {}

            const notAnEvent = { from: (_event: OrderPlaced): object => ({}) };

            const targets: readonly unknown[] = [OrderShipped, OrderPlacedWithoutFrom, notAnEvent];

            for (const target of targets)
            {
                const refusal = FailureCapture.thrown(
                    () => registry.addPublication(OrderPlaced, target as PublishableEventClass<OrderPlaced, OrderPlacedEvent>, ORIGIN),
                    ListenerRegistrationError
                );

                expect(refusal.reason).toBe("invalid-publication-target");
            }

            expect(registry.listenersFor(OrderPlaced)).toEqual([]);
        });

        test("a framework event class as a publication target is refused as invalid-publication-target, even one with a static from(), so no commit can release into a framework event's listeners", () => {
            const registry = new ListenerRegistry();

            class OrderStoredByTheFramework extends FrameworkEvent
            {
                public static from(_event: OrderPlaced): OrderStoredByTheFramework
                {
                    return new OrderStoredByTheFramework();
                }
            }

            const refusal = FailureCapture.thrown(
                () => registry.addPublication(OrderPlaced, OrderStoredByTheFramework as never, ORIGIN),
                ListenerRegistrationError
            );

            expect(refusal.reason).toBe("invalid-publication-target");
            expect(refusal.message).toContain("OrderPlaced cannot be published as OrderStoredByTheFramework");
            expect(registry.listenersFor(OrderPlaced)).toEqual([]);
        });

        test("the same publication twice is refused as duplicate-publication, whichever form made the first", () => {
            const registry = new ListenerRegistry();

            registry.addPublication(OrderPlaced, OrderPlacedEvent, ORIGIN);

            const refusal = FailureCapture.thrown(() => registry.addPublication(OrderPlaced, OrderPlacedEvent, ORIGIN), ListenerRegistrationError);

            expect(refusal.reason).toBe("duplicate-publication");
            expect(refusal.message).toContain("OrderPlaced is already published as OrderPlacedEvent");
        });
    });

    describe("queued listeners", () => {
        test("a listener class declaring queued = true is held as a queued-listener with the queue connected, beside an inline one, in registration order", () => {
            const registry = new ListenerRegistry();
            const { queue } = recordingListenerQueue();

            registry.connectQueue(queue);
            registry.addListenerClass(UserRegisteredEvent, SendWelcomeEmail, ORIGIN);
            registry.addListenerClass(UserRegisteredEvent, QueuedWelcomeEmail, ORIGIN);
            registry.close();

            const registrations = registry.listenersFor(UserRegisteredEvent);
            const queuedRegistration = registrations[1];

            expect(describeRegistrations(registrations)).toEqual(["class:SendWelcomeEmail", "queued:QueuedWelcomeEmail"]);
            expect(queuedRegistration?.kind === "queued-listener" ? queuedRegistration.queue : null).toBe(queue);
        });

        test("the queue is asked about each queued listener as it is registered, and never about an inline one", () => {
            const registry = new ListenerRegistry();
            const { queue, listenersAskedAbout } = recordingListenerQueue();

            registry.connectQueue(queue);
            registry.addListenerClass(UserRegisteredEvent, SendWelcomeEmail, ORIGIN);
            registry.addListenerClass(UserRegisteredEvent, QueuedWelcomeEmail, ORIGIN);
            registry.addListenerClass(AccountEvent, QueuedWelcomeEmail, ORIGIN);

            expect(listenersAskedAbout).toEqual([QueuedWelcomeEmail, QueuedWelcomeEmail]);
        });

        test("a queued listener for a domain event is refused as queued-domain-event ahead of every other check: with no queue connected, and without the queue being asked", () => {
            const unconnected = new ListenerRegistry();
            const connected = new ListenerRegistry();
            const { queue, listenersAskedAbout } = recordingListenerQueue();

            connected.connectQueue(queue);

            for (const registry of [unconnected, connected])
            {
                const refusal = FailureCapture.thrown(
                    () => registry.addListenerClass(OrderPlaced, QueuedOrderAudit, ORIGIN),
                    ListenerRegistrationError
                );

                expect(refusal.reason).toBe("queued-domain-event");
                expect(refusal.message).toContain("QueuedOrderAudit is a queued listener, and OrderPlaced is a domain event");
                expect(registry.listenersFor(OrderPlaced)).toEqual([]);
            }

            expect(listenersAskedAbout).toEqual([]);
        });

        test("with no queue connected, a queued listener is refused as no-queued-delivery, naming it, while an inline listener still registers", () => {
            const registry = new ListenerRegistry();

            registry.addListenerClass(UserRegisteredEvent, SendWelcomeEmail, ORIGIN);

            const refusal = FailureCapture.thrown(
                () => registry.addListenerClass(UserRegisteredEvent, QueuedWelcomeEmail, ORIGIN),
                ListenerRegistrationError
            );

            expect(refusal.reason).toBe("no-queued-delivery");
            expect(refusal.message).toContain("QueuedWelcomeEmail is a queued listener, but this application booted without the Queue framework module");
            expect(describeRegistrations(registry.listenersFor(UserRegisteredEvent))).toEqual(["class:SendWelcomeEmail"]);
        });

        test("a listener the queue refuses is refused as unqueueable-listener, quoting the queue's message and keeping its error as the cause", () => {
            const registry = new ListenerRegistry();
            const queueRefusal = new Error("its 'delay' option must be a Duration of a fixed length");

            registry.connectQueue(recordingListenerQueue(queueRefusal).queue);

            const refusal = FailureCapture.thrown(
                () => registry.addListenerClass(UserRegisteredEvent, QueuedWelcomeEmail, ORIGIN),
                ListenerRegistrationError
            );

            expect(refusal.reason).toBe("unqueueable-listener");
            expect(refusal.cause).toBe(queueRefusal);
            expect(refusal.message).toContain("QueuedWelcomeEmail is a queued listener the queue refused: its 'delay' option must be a Duration of a fixed length");
            expect(registry.listenersFor(UserRegisteredEvent)).toEqual([]);
        });

        test("a queue refusal that is not an Error, one nothing can turn into text included, is still refused as unqueueable-listener", () => {
            const registry = new ListenerRegistry();
            const prototypeLessRefusal: unknown = Object.create(null);

            registry.connectQueue(recordingListenerQueue(prototypeLessRefusal).queue);

            const refusal = FailureCapture.thrown(
                () => registry.addListenerClass(UserRegisteredEvent, QueuedWelcomeEmail, ORIGIN),
                ListenerRegistrationError
            );

            expect(refusal.reason).toBe("unqueueable-listener");
            expect(refusal.cause).toBe(prototypeLessRefusal);
            expect(refusal.message).toContain("QueuedWelcomeEmail is a queued listener the queue refused: ");
        });
    });

    describe("the classes graph validation walks", () => {
        test("a queued listener is listed too, since a worker resolves it from the same container", () => {
            const registry = new ListenerRegistry();

            registry.connectQueue(recordingListenerQueue().queue);
            registry.addListenerClass(UserRegisteredEvent, QueuedWelcomeEmail, ORIGIN);
            registry.addListenerClass(UserRegisteredEvent, SendWelcomeEmail, ORIGIN);
            registry.addListenerClass(AccountEvent, QueuedWelcomeEmail, ORIGIN);

            expect(registry.listenerClasses()).toEqual([QueuedWelcomeEmail, SendWelcomeEmail]);
        });

        test("listenerClasses() lists every listener and subscriber class once, in registration order, and no closure or publication", () => {
            const registry = new ListenerRegistry();

            registry.addListenerClass(UserRegisteredEvent, SendWelcomeEmail, ORIGIN);
            registry.addClosure(UserRegisteredEvent, () => undefined, ORIGIN);
            registry.addSubscriberHandler(UserRegisteredEvent, AccountNotifications, () => undefined, ORIGIN);
            registry.addSubscriberHandler(PasswordChangedEvent, AccountNotifications, () => undefined, ORIGIN);
            registry.addListenerClass(AccountEvent, SendWelcomeEmail, ORIGIN);
            registry.addPublication(OrderPlaced, OrderPlacedEvent, ORIGIN);

            expect(registry.listenerClasses()).toEqual([SendWelcomeEmail, AccountNotifications]);
        });
    });
});
