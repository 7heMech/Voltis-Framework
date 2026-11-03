import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";
import { ListenerRegistrationError } from "@voltis/modules/Events/Errors/ListenerRegistrationError";
import { EventProtocol } from "@voltis/modules/Events/EventProtocol";
import type { ListenerRegistry } from "@voltis/modules/Events/ListenerRegistry";
import { PublicationRegistrar } from "@voltis/modules/Events/PublicationRegistrar";
import { SubscriptionRegistrar } from "@voltis/modules/Events/SubscriptionRegistrar";
import type { EventConstructor } from "@voltis/modules/Events/Types/EventConstructor";
import type { ListenerClosure } from "@voltis/modules/Events/Types/ListenerClosure";
import type { ListenerConstructor } from "@voltis/modules/Events/Types/ListenerConstructor";
import type { ListenerReference } from "@voltis/modules/Events/Types/ListenerReference";
import type { PublishableEventClass } from "@voltis/modules/Events/Types/PublishableEventClass";
import type { PublisherConstructor } from "@voltis/modules/Events/Types/PublisherConstructor";
import type { RegistrationOrigin } from "@voltis/modules/Events/Types/RegistrationOrigin";
import type { SubscriberConstructor } from "@voltis/modules/Events/Types/SubscriberConstructor";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";

/**
 * One module's registration surface: the one place a module wires its
 * reactions to events.
 *
 * ```ts
 * events.listen(UserRegisteredEvent, [SendWelcomeEmail, CreateDefaultTeam]);
 * events.listen(UserRegisteredEvent, async (event) => { … });
 * events.subscribe(AccountNotifications);
 * events.publish(OrderPlaced, OrderPlacedEvent);
 * events.publish(OrdersPublisher);
 * ```
 *
 * Every call is checked as it is made, at boot, and a refused one
 * throws `ListenerRegistrationError` naming this module. A registrar
 * kept and called after the registration window closes is refused too.
 */
export class EventRegistrar
{
    public static readonly displayName: string = "EventRegistrar";

    private readonly registry: ListenerRegistry;

    private readonly moduleLabel: string;

    private registrationCount: number = 0;

    /**
     * `moduleLabel` names the module in every refusal, and in the
     * description of each closure it registers.
     */
    public constructor(registry: ListenerRegistry, moduleLabel: string)
    {
        this.registry = registry;
        this.moduleLabel = moduleLabel;
    }

    /**
     * Registers one listener, or several, for `eventClass`: classes
     * extending `Listener`, which the container resolves for each
     * dispatch, and closures. They run in the order given, after any
     * registered for this event class before them.
     */
    public listen<EventType extends DispatchableEvent>(
        eventClass: EventConstructor<EventType>,
        listeners: ListenerReference<EventType> | readonly ListenerReference<EventType>[]
    ): void
    {
        const listenerList = Array.isArray(listeners) ? listeners : [listeners as ListenerReference<EventType>];

        if (listenerList.length === 0)
        {
            throw new ListenerRegistrationError(
                "no-listeners",
                this.moduleLabel,
                `listen() was given no listeners for ${readConstructorName(eventClass)}.`
            );
        }

        for (const listener of listenerList)
        {
            this.listenWith(eventClass, listener);
        }
    }

    /**
     * Subscribes a class extending `Subscriber`: its static
     * `subscribe()` runs now, declaring each event it handles and the
     * handler for it. The subscriber is resolved from the container for
     * each dispatch.
     */
    public subscribe<SubscriberType extends object>(subscriberClass: SubscriberConstructor<SubscriberType>): void
    {
        const origin = this.nextOrigin();

        if (EventProtocol.isSubscriberClass(subscriberClass) === false || typeof Reflect.get(subscriberClass, "subscribe") !== "function")
        {
            throw new ListenerRegistrationError(
                "not-a-subscriber",
                this.moduleLabel,
                `${readConstructorName(subscriberClass)} is not a subscriber: subscribe() takes a class extending the ` +
                "app's shared Subscriber base, with a static subscribe() declaring the events it handles."
            );
        }

        this.registry.claimSubscriber(subscriberClass, origin);

        const subscriptions = new SubscriptionRegistrar<SubscriberType>(this.registry, subscriberClass, () => this.nextOrigin());

        subscriberClass.subscribe(subscriptions);

        if (subscriptions.handlerCount === 0)
        {
            throw new ListenerRegistrationError(
                "empty-subscriber",
                this.moduleLabel,
                `${readConstructorName(subscriberClass)}'s subscribe() declared no handler, so the subscriber would ` +
                "never run. Declare a handler for each event it handles with events.on()."
            );
        }
    }

    /**
     * Publishes a domain event as an application event, once a commit
     * releases it: `targetClass`'s static `from()` builds the
     * application event, which is delivered to its own listeners — the
     * ones other modules register. It is a new event, with its own
     * `eventId` and `occurredAt`; `from()` copies the domain event's
     * `occurredAt` into a field of its own when listeners need it.
     */
    public publish<SourceEventType extends DispatchableEvent, TargetEventType extends DispatchableEvent>(
        sourceClass: EventConstructor<SourceEventType>,
        targetClass: PublishableEventClass<SourceEventType, TargetEventType>
    ): void;
    /**
     * Registers a class extending `Publisher`: its static `publish()`
     * runs now, declaring every domain event the module publishes, and
     * as what.
     */
    public publish(publisherClass: PublisherConstructor): void;
    public publish(
        sourceOrPublisherClass: EventConstructor | PublisherConstructor,
        targetClass?: PublishableEventClass<DispatchableEvent, DispatchableEvent>
    ): void
    {
        if (targetClass !== undefined)
        {
            this.registry.addPublication(sourceOrPublisherClass as EventConstructor, targetClass, this.nextOrigin());

            return;
        }

        this.publishThrough(sourceOrPublisherClass as PublisherConstructor);
    }

    private listenWith<EventType extends DispatchableEvent>(
        eventClass: EventConstructor<EventType>,
        listener: ListenerReference<EventType>
    ): void
    {
        const origin = this.nextOrigin();

        if (EventRegistrar.isListenerClassWithHandle(listener))
        {
            this.registry.addListenerClass(eventClass, listener as ListenerConstructor<EventType>, origin);

            return;
        }

        if (typeof listener === "function" && EventRegistrar.isClassDeclaration(listener) === false)
        {
            this.registry.addClosure(eventClass, listener as ListenerClosure<EventType>, origin);

            return;
        }

        throw new ListenerRegistrationError(
            "not-a-listener",
            this.moduleLabel,
            `${readConstructorName(listener)}, registered for ${readConstructorName(eventClass)}, is not a listener. ` +
            "A listener is a class extending the app's shared Listener base, with a handle() method, or a closure."
        );
    }

    private publishThrough(publisherClass: PublisherConstructor): void
    {
        const origin = this.nextOrigin();

        if (EventProtocol.isPublisherClass(publisherClass) === false || typeof Reflect.get(publisherClass, "publish") !== "function")
        {
            throw new ListenerRegistrationError(
                "not-a-publisher",
                this.moduleLabel,
                `${readConstructorName(publisherClass)} is not a publisher: publish() with one argument takes a class ` +
                "extending the app's shared Publisher base, with a static publish() declaring what the module publishes."
            );
        }

        this.registry.claimPublisher(publisherClass, origin);

        const publications = new PublicationRegistrar(this.registry, () => this.nextOrigin());

        publisherClass.publish(publications);

        if (publications.publicationCount === 0)
        {
            throw new ListenerRegistrationError(
                "empty-publisher",
                this.moduleLabel,
                `${readConstructorName(publisherClass)}'s publish() declared nothing. Declare each publication ` +
                "with events.publish(DomainEventClass, ApplicationEventClass)."
            );
        }
    }

    private nextOrigin(): RegistrationOrigin
    {
        this.registrationCount += 1;

        return { moduleLabel: this.moduleLabel, position: this.registrationCount };
    }

    /**
     * Whether `value` is a class extending `Listener` that declares a
     * `handle()` method. One without would otherwise be registered and
     * fail only at its first dispatch.
     */
    private static isListenerClassWithHandle(value: unknown): boolean
    {
        if (EventProtocol.isListenerClass(value) === false)
        {
            return false;
        }

        const prototype: unknown = Reflect.get(value as object, "prototype");

        return typeof prototype === "object" && prototype !== null && typeof Reflect.get(prototype, "handle") === "function";
    }

    /**
     * Whether `value` was written with `class`: a class that does not
     * extend `Listener` would otherwise be taken for a closure and fail
     * only at its first dispatch, when calling it without `new` throws.
     * A class body keeps its `class` keyword through minification.
     */
    private static isClassDeclaration(value: unknown): boolean
    {
        return typeof value === "function" && Function.prototype.toString.call(value).startsWith("class");
    }
}
