import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";
import { ListenerRegistrationError } from "@voltis/modules/Events/Errors/ListenerRegistrationError";
import { ListenerRegistryClosedError } from "@voltis/modules/Events/Errors/ListenerRegistryClosedError";
import { EventProtocol } from "@voltis/modules/Events/EventProtocol";
import type { EventConstructor } from "@voltis/modules/Events/Types/EventConstructor";
import type { ListenerClosure } from "@voltis/modules/Events/Types/ListenerClosure";
import type { ListenerConstructor } from "@voltis/modules/Events/Types/ListenerConstructor";
import type { ListenerRegistration } from "@voltis/modules/Events/Types/ListenerRegistration";
import type { PublishableEventClass } from "@voltis/modules/Events/Types/PublishableEventClass";
import type { QueuedListenerQueue } from "@voltis/modules/Events/Types/QueuedListenerQueue";
import type { RegistrationOrigin } from "@voltis/modules/Events/Types/RegistrationOrigin";
import type { SubscriptionHandler } from "@voltis/modules/Events/Types/SubscriptionHandler";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";

/**
 * Every listener, subscriber handler and publication the application's
 * modules registered, keyed by the event class each was registered
 * for, in registration order. One registry belongs to one dispatcher,
 * built fresh on every boot.
 *
 * Registration happens only while the registry is open, through the
 * registration window the boot opens and closes. After that nothing
 * can be added, so the listeners every request sees are fixed for the
 * life of the application, and the answer for each event class is
 * worked out once and kept.
 *
 * A registration is refused, before anything is added, when its
 * classes are not what they claim to be or it repeats an earlier one —
 * see `ListenerRegistrationReason`. Closures are never duplicates: two
 * closures are two listeners.
 *
 * Internal to the Events module: modules reach it through an
 * `EventRegistrar` the registration window builds.
 */
export class ListenerRegistry
{
    public static readonly displayName: string = "ListenerRegistry";

    private readonly registrationsByEventClass = new Map<EventConstructor, ListenerRegistration[]>();

    private readonly answersByEventClass = new Map<EventConstructor, readonly ListenerRegistration[]>();

    private readonly subscribedClasses = new Set<object>();

    private readonly publisherClasses = new Set<object>();

    private state: "open" | "closed" | "without-dispatcher" = "open";

    /** What queues a queued listener's deliveries, once the Queue module connects it. */
    private queue: QueuedListenerQueue | null = null;

    /**
     * A registry for an application booted without the Events module,
     * which refuses every registration: nothing would deliver an event
     * to what it registered.
     */
    public static withoutDispatcher(): ListenerRegistry
    {
        const registry = new ListenerRegistry();

        registry.state = "without-dispatcher";

        return registry;
    }

    /** Whether registrations are still accepted. */
    public get isOpen(): boolean
    {
        return this.state === "open";
    }

    /** Stops accepting registrations; what each event class hears is fixed from here on. */
    public close(): void
    {
        this.state = "closed";
    }

    /**
     * Hands the registry the queue, so a queued listener can be
     * registered: the Queue module's, through the dispatcher, before any
     * `events()` hook runs. Without it, every queued listener is refused.
     */
    public connectQueue(queue: QueuedListenerQueue): void
    {
        this.queue = queue;
    }

    /**
     * Registers a `Listener` class for `eventClass`: one that runs in the
     * code that dispatched, or, when it declares `queued = true`, one the
     * dispatcher queues a delivery to.
     */
    public addListenerClass<EventType extends DispatchableEvent>(
        eventClass: EventConstructor<EventType>,
        listenerClass: ListenerConstructor<EventType>,
        origin: RegistrationOrigin
    ): void
    {
        this.requireOpen(origin);
        this.requireEventClass(eventClass, origin);

        const alreadyRegistered = this.registrationsOf(eventClass).some(
            (registration) => (registration.kind === "listener-class" || registration.kind === "queued-listener")
                && registration.listenerClass === listenerClass
        );

        if (alreadyRegistered)
        {
            throw new ListenerRegistrationError(
                "duplicate-listener",
                origin.moduleLabel,
                `${readConstructorName(listenerClass)} is already registered for ${readConstructorName(eventClass)}. ` +
                "A listener class runs once per event; register it once."
            );
        }

        // Erased once, here: the registry hands this listener only events
        // of `eventClass` or a subclass, which its typed `handle()` accepts.
        const erasedListenerClass = listenerClass as unknown as Extract<ListenerRegistration, { kind: "listener-class" }>["listenerClass"];

        if (EventProtocol.isQueuedListener(listenerClass))
        {
            this.append(eventClass, {
                kind: "queued-listener",
                eventClass: eventClass,
                listenerClass: erasedListenerClass,
                queue: this.requireQueueable(eventClass, erasedListenerClass, origin),
                origin: origin,
            });

            return;
        }

        this.append(eventClass, {
            kind: "listener-class",
            eventClass: eventClass,
            listenerClass: erasedListenerClass,
            origin: origin,
        });
    }

    /** Registers a closure for `eventClass`. */
    public addClosure<EventType extends DispatchableEvent>(
        eventClass: EventConstructor<EventType>,
        closure: ListenerClosure<EventType>,
        origin: RegistrationOrigin
    ): void
    {
        this.requireOpen(origin);
        this.requireEventClass(eventClass, origin);

        this.append(eventClass, {
            kind: "closure",
            eventClass: eventClass,
            // Erased once, here, as the listener class above is.
            closure: closure as (event: DispatchableEvent) => unknown,
            origin: origin,
        });
    }

    /**
     * Claims `subscriberClass` for one `subscribe()` run, refusing a
     * subscriber subscribed before.
     */
    public claimSubscriber(subscriberClass: object, origin: RegistrationOrigin): void
    {
        this.requireOpen(origin);

        if (this.subscribedClasses.has(subscriberClass))
        {
            throw new ListenerRegistrationError(
                "duplicate-subscriber",
                origin.moduleLabel,
                `${readConstructorName(subscriberClass)} is already subscribed. A subscriber is subscribed once; ` +
                "its static subscribe() declares every event it handles."
            );
        }

        this.subscribedClasses.add(subscriberClass);
    }

    /** Registers one handler a subscriber's `subscribe()` declared for `eventClass`. */
    public addSubscriberHandler<SubscriberType extends object, EventType extends DispatchableEvent>(
        eventClass: EventConstructor<EventType>,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- `any[]`: the container injects the subscriber's constructor dependencies.
        subscriberClass: new (...args: any[]) => SubscriberType,
        handler: SubscriptionHandler<SubscriberType, EventType>,
        origin: RegistrationOrigin
    ): void
    {
        this.requireOpen(origin);
        this.requireEventClass(eventClass, origin);

        this.append(eventClass, {
            kind: "subscriber",
            eventClass: eventClass,
            subscriberClass: subscriberClass,
            // Erased once, here: the registry calls this handler only
            // with the subscriber it was declared on and events of
            // `eventClass` or a subclass.
            handler: handler as unknown as (subscriber: object, event: DispatchableEvent) => unknown,
            origin: origin,
        });
    }

    /**
     * Claims `publisherClass` for one `publish()` run, refusing a
     * publisher registered before.
     */
    public claimPublisher(publisherClass: object, origin: RegistrationOrigin): void
    {
        this.requireOpen(origin);

        if (this.publisherClasses.has(publisherClass))
        {
            throw new ListenerRegistrationError(
                "duplicate-publisher",
                origin.moduleLabel,
                `${readConstructorName(publisherClass)} is already registered. A publisher is registered once; ` +
                "its static publish() declares every event it publishes."
            );
        }

        this.publisherClasses.add(publisherClass);
    }

    /**
     * Registers a publication: once a commit releases `sourceClass`,
     * `targetClass.from()` builds the application event that publishes
     * it, which is then delivered to its own listeners.
     */
    public addPublication<SourceEventType extends DispatchableEvent, TargetEventType extends DispatchableEvent>(
        sourceClass: EventConstructor<SourceEventType>,
        targetClass: PublishableEventClass<SourceEventType, TargetEventType>,
        origin: RegistrationOrigin
    ): void
    {
        this.requireOpen(origin);
        this.requireEventClass(sourceClass, origin);

        if (EventProtocol.isReleasedByCommit(sourceClass) === false)
        {
            throw new ListenerRegistrationError(
                "not-a-domain-event",
                origin.moduleLabel,
                `${readConstructorName(sourceClass)} is not a domain event, so it cannot be published. publish() ` +
                "republishes a domain event as an application event; listen to an application event directly."
            );
        }

        if (EventProtocol.isEventClass(targetClass) === false
            || EventProtocol.isReleasedByCommit(targetClass)
            || EventProtocol.isDispatchedByFramework(targetClass)
            || typeof Reflect.get(targetClass, "from") !== "function")
        {
            throw new ListenerRegistrationError(
                "invalid-publication-target",
                origin.moduleLabel,
                `${readConstructorName(sourceClass)} cannot be published as ${readConstructorName(targetClass)}: the ` +
                "target must be an application event class with a static from() that builds it from the domain event."
            );
        }

        const alreadyPublished = this.registrationsOf(sourceClass).some(
            (registration) => registration.kind === "publication" && registration.targetClass === targetClass
        );

        if (alreadyPublished)
        {
            throw new ListenerRegistrationError(
                "duplicate-publication",
                origin.moduleLabel,
                `${readConstructorName(sourceClass)} is already published as ${readConstructorName(targetClass)}, ` +
                "inline or through a publisher. Publish it once."
            );
        }

        this.append(sourceClass, {
            kind: "publication",
            eventClass: sourceClass,
            targetClass: targetClass,
            // Erased once, here: the registry builds the target only from
            // events of `sourceClass` or a subclass, which `from()` accepts.
            buildTarget: (event: DispatchableEvent) => targetClass.from(event as SourceEventType),
            origin: origin,
        });
    }

    /**
     * What an event of `eventClass` reaches, in the order it reaches
     * them: the registrations for the class itself first, then each
     * ancestor's up to the root, each class's in registration order.
     * Worked out once per class after the registry closes.
     */
    public listenersFor(eventClass: EventConstructor): readonly ListenerRegistration[]
    {
        const knownAnswer = this.answersByEventClass.get(eventClass);

        if (knownAnswer !== undefined)
        {
            return knownAnswer;
        }

        const answer = this.collectAlongPrototypeChain(eventClass);

        if (this.state === "closed")
        {
            this.answersByEventClass.set(eventClass, answer);
        }

        return answer;
    }

    /** Whether an event of `eventClass` would reach anything. */
    public hasListeners(eventClass: EventConstructor): boolean
    {
        return this.listenersFor(eventClass).length > 0;
    }

    /**
     * Every class the container resolves for a dispatch — listener
     * classes and subscriber classes — once each, in registration
     * order: the roots boot-time graph validation walks.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- `any[]`: the container injects these classes' constructor dependencies.
    public listenerClasses(): readonly (new (...args: any[]) => object)[]
    {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above.
        const classes = new Set<new (...args: any[]) => object>();

        for (const registrations of this.registrationsByEventClass.values())
        {
            for (const registration of registrations)
            {
                // A queued listener is resolved by a worker, from the same
                // container, so it is a root too.
                if (registration.kind === "listener-class" || registration.kind === "queued-listener")
                {
                    classes.add(registration.listenerClass);
                }
                else if (registration.kind === "subscriber")
                {
                    classes.add(registration.subscriberClass);
                }
            }
        }

        return [...classes];
    }

    private collectAlongPrototypeChain(eventClass: EventConstructor): readonly ListenerRegistration[]
    {
        const collected: ListenerRegistration[] = [];
        let currentClass: unknown = eventClass;

        while (EventProtocol.isEventClass(currentClass))
        {
            collected.push(...this.registrationsOf(currentClass as EventConstructor));
            currentClass = Object.getPrototypeOf(currentClass);
        }

        return collected;
    }

    private registrationsOf(eventClass: EventConstructor): readonly ListenerRegistration[]
    {
        return this.registrationsByEventClass.get(eventClass) ?? [];
    }

    private append(eventClass: EventConstructor, registration: ListenerRegistration): void
    {
        const registrations = this.registrationsByEventClass.get(eventClass);

        if (registrations === undefined)
        {
            this.registrationsByEventClass.set(eventClass, [registration]);

            return;
        }

        registrations.push(registration);
    }

    private requireOpen(origin: RegistrationOrigin): void
    {
        if (this.state === "without-dispatcher")
        {
            throw new ListenerRegistrationError(
                "no-event-dispatcher",
                origin.moduleLabel,
                "this application booted without the Events framework module, so no event dispatcher would " +
                "deliver an event to what it registers."
            );
        }

        if (this.state === "closed")
        {
            throw new ListenerRegistryClosedError(origin.moduleLabel);
        }
    }

    /**
     * The checks a queued listener passes as it is registered, so a
     * mistake fails the boot rather than the first dispatch: its event is
     * neither a domain event nor a framework event, a queue is connected,
     * and the queue accepts the listener's class and options.
     */
    private requireQueueable(
        eventClass: EventConstructor,
        listenerClass: ListenerConstructor,
        origin: RegistrationOrigin
    ): QueuedListenerQueue
    {
        if (EventProtocol.isReleasedByCommit(eventClass))
        {
            throw new ListenerRegistrationError(
                "queued-domain-event",
                origin.moduleLabel,
                `${readConstructorName(listenerClass)} is a queued listener, and ${readConstructorName(eventClass)} is a ` +
                "domain event, which stays inside its module and cannot be queued. Publish it as an application event " +
                "and register the listener for that."
            );
        }

        // TODO: queued listeners on framework events need a registry of the
        // framework's event classes that a worker can find a queued event's
        // class in, as the framework job registry does for its jobs: a
        // worker finds an event class only among the app's scanned classes.
        if (EventProtocol.isDispatchedByFramework(eventClass))
        {
            throw new ListenerRegistrationError(
                "queued-framework-event",
                origin.moduleLabel,
                `${readConstructorName(listenerClass)} is a queued listener, and ${readConstructorName(eventClass)} is a ` +
                "framework event, which is never queued: a worker could not find the event's class again. Register a " +
                "listener that runs in-process, and queue a job from it for work that should not hold the request up."
            );
        }

        if (this.queue === null)
        {
            throw new ListenerRegistrationError(
                "no-queued-delivery",
                origin.moduleLabel,
                `${readConstructorName(listenerClass)} is a queued listener, but this application booted without the ` +
                "Queue framework module, so nothing would queue its deliveries."
            );
        }

        try
        {
            this.queue.requireQueueableListener(listenerClass);
        }
        catch (queueRefusal)
        {
            throw new ListenerRegistrationError(
                "unqueueable-listener",
                origin.moduleLabel,
                `${readConstructorName(listenerClass)} is a queued listener the queue refused: ` +
                (ThrownValueDescriber.messageOf(queueRefusal)),
                { cause: queueRefusal }
            );
        }

        return this.queue;
    }

    private requireEventClass(eventClass: unknown, origin: RegistrationOrigin): void
    {
        if (EventProtocol.isEventClass(eventClass) === false)
        {
            throw new ListenerRegistrationError(
                "not-an-event",
                origin.moduleLabel,
                `${readConstructorName(eventClass)} is not an event class. Listen to, and publish, classes that ` +
                "extend the app's shared DomainEvent or ApplicationEvent bases."
            );
        }
    }
}
