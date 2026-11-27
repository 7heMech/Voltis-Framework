import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeEndedError } from "@voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { CommittedEventDelivery } from "@voltis/modules/Events/CommittedEventDelivery";
import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";
import { DomainEventAlreadyReleasedError } from "@voltis/modules/Events/Errors/DomainEventAlreadyReleasedError";
import { DomainEventDispatchError } from "@voltis/modules/Events/Errors/DomainEventDispatchError";
import { EventDeliveryFailedError } from "@voltis/modules/Events/Errors/EventDeliveryFailedError";
import { EventDispatchDepthExceededError } from "@voltis/modules/Events/Errors/EventDispatchDepthExceededError";
import { EventDispatcherClosedError } from "@voltis/modules/Events/Errors/EventDispatcherClosedError";
import { EventDispatcherNotReadyError } from "@voltis/modules/Events/Errors/EventDispatcherNotReadyError";
import { EventDispatcherWiringError } from "@voltis/modules/Events/Errors/EventDispatcherWiringError";
import { EventPayloadError } from "@voltis/modules/Events/Errors/EventPayloadError";
import { FrameworkEventDispatchError } from "@voltis/modules/Events/Errors/FrameworkEventDispatchError";
import { InvalidEventError } from "@voltis/modules/Events/Errors/InvalidEventError";
import { QueuedDomainEventError } from "@voltis/modules/Events/Errors/QueuedDomainEventError";
import { EventProtocol } from "@voltis/modules/Events/EventProtocol";
import { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import { DispatchChain } from "@voltis/modules/Events/Internal/DispatchChain";
import { EventPayloadGuard } from "@voltis/modules/Events/Internal/EventPayloadGuard";
import { ListenerRegistrationWindow } from "@voltis/modules/Events/ListenerRegistrationWindow";
import { ListenerRegistry } from "@voltis/modules/Events/ListenerRegistry";
import type { EventConstructor } from "@voltis/modules/Events/Types/EventConstructor";
import type { ListenerRegistration } from "@voltis/modules/Events/Types/ListenerRegistration";
import type { QueuedListenerQueue } from "@voltis/modules/Events/Types/QueuedListenerQueue";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import { hasGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { log } from "@voltis/modules/Logging/Helpers/log";

/**
 * How a delivery treats a listener's failure: `rethrow` hands the
 * listener's own error to the caller of `dispatch()`; `wrap` rethrows
 * it as `EventDeliveryFailedError`, for a delivery that runs after its
 * commit has stood.
 */
type FailureHandling = "rethrow" | "wrap";

/** A queued listener's registration. */
type QueuedListenerRegistration = Extract<ListenerRegistration, { kind: "queued-listener" }>;

/**
 * Delivers events to the listeners the application's modules
 * registered: in-process, one listener at a time, in registration
 * order, each awaited. `await dispatch(event)` resolves once every
 * listener has run.
 *
 * ```ts
 * await this.events.dispatch(new PasswordChangedEvent(userId));
 * ```
 *
 * An event reaches the listeners registered for its class, then those
 * registered for each class it extends. A listener class is resolved
 * from the container for each dispatch, in the calling code's request
 * scope, so it may inject request-scoped services. A queued listener —
 * one declaring `queued = true` — is not run here: its turn queues one
 * delivery of the event, which a queue worker runs, so the dispatch
 * resolves once the delivery is queued. The first listener to fail, or
 * the first delivery that cannot be queued, stops the dispatch, and its
 * error is rethrown as it is, so an exception handler still matches it.
 *
 * Refused, before any listener runs: something that is not an event
 * (`InvalidEventError`); a domain event, which only the commit that
 * writes its aggregate releases (`DomainEventDispatchError`); a
 * framework event, which only the framework module that owns it
 * dispatches (`FrameworkEventDispatchError`); a dispatch before every module's `events()` hook has run
 * (`EventDispatcherNotReadyError`) or after the dispatcher closed at
 * shutdown (`EventDispatcherClosedError`); one from work whose request
 * scope has ended (`RequestScopeEndedError`); one nested more than
 * `DispatchChain.MAXIMUM_DISPATCH_DEPTH` deep inside other deliveries
 * (`EventDispatchDepthExceededError`), almost always a cycle; an event
 * that has listeners and holds an object the ORM handed out
 * (`EventPayloadError`); and, when one of its listeners is queued, a
 * domain event (`QueuedDomainEventError`) or an event the queue could
 * not carry, with the queue's own error.
 *
 * One dispatcher serves the application, built fresh on every boot,
 * and is reached through the container, the `Events` facade or the
 * `events()` helper. Its framework seams are the boot's own wiring:
 * `openRegistration()`, `connectUnitOfWork()` and
 * `connectQueuedDelivery()`, each called once, and
 * `connectFrameworkEvents()`, which framework modules call while they
 * register and `closeFrameworkEvents()` then shuts for good.
 */
export class EventDispatcher
{
    public static readonly displayName: string = "EventDispatcher";

    /** How many of a chain's most recent events a depth refusal names. */
    private static readonly RECENT_CHAIN_LENGTH: number = 8;

    private readonly container: ServiceContainer;

    private readonly registry: ListenerRegistry = new ListenerRegistry();

    /**
     * The domain events already released, so none is delivered twice.
     * Weakly held: an entry goes when its event is collected, so the
     * set never keeps an event alive and needs no clearing.
     */
    private readonly releasedDomainEvents = new WeakSet<DispatchableEvent>();

    private registrationOpened: boolean = false;

    private unitOfWorkConnected: boolean = false;

    private queuedDeliveryConnected: boolean = false;

    private frameworkEventsClosed: boolean = false;

    /**
     * The framework event classes a queued listener would have reached,
     * each reported once. Bounded by the framework's own event classes.
     */
    private readonly frameworkEventsReportedWithQueuedListeners = new Set<EventConstructor>();

    private closedAtShutdown: boolean = false;

    /** `container` resolves listener and subscriber classes for each dispatch. */
    public constructor(container: ServiceContainer)
    {
        this.container = container;
    }

    /** Delivers `event` to its listeners now, resolving once every one has run. */
    public async dispatch(event: DispatchableEvent): Promise<void>
    {
        this.requireApplicationEvent(event);
        this.requireReadyAndNotShutDown(event);
        this.requireLiveScope(event, "dispatch");

        await this.deliver(event, "rethrow");
    }

    /**
     * Whether an event of `eventClass` would reach any listener — its
     * own or an ancestor's. Cheap, so code that builds an event only to
     * dispatch it can skip building it when nothing listens.
     */
    public hasListeners(eventClass: EventConstructor): boolean
    {
        return this.registry.hasListeners(eventClass);
    }

    /**
     * Opens the registration window: the kernel's, called once per boot
     * to run every module's `events()` hook, then close it. Refused a
     * second time.
     */
    public openRegistration(): ListenerRegistrationWindow
    {
        if (this.registrationOpened)
        {
            throw new EventDispatcherWiringError("registration-already-opened");
        }

        this.registrationOpened = true;

        return new ListenerRegistrationWindow(this.registry);
    }

    /**
     * Connects the unit of work: the Database module's, called once per
     * boot. The handle it returns is the one path that releases domain
     * events, and the path for events declared on a commit or a
     * transaction. Refused a second time.
     */
    public connectUnitOfWork(): CommittedEventDelivery
    {
        if (this.unitOfWorkConnected)
        {
            throw new EventDispatcherWiringError("unit-of-work-already-connected");
        }

        this.unitOfWorkConnected = true;

        return new CommittedEventDelivery({
            requireDeclarable: (event) =>
            {
                this.requireApplicationEvent(event);
                this.requireDeliverable(event, this.registry.listenersFor(event.constructor as EventConstructor));
            },
            requireReleasable: (event) =>
            {
                this.refuseFrameworkEvent(event);
                this.requireDeliverable(event, this.registry.listenersFor(event.constructor as EventConstructor));
            },
            releaseDomainEvent: async (event) => await this.releaseDomainEvent(event),
            deliverDeclared: async (event) => await this.deliverDeclaredEvent(event),
            dispatchDeclaredAtOnce: async (events) => await this.dispatchDeclaredAtOnce(events),
        });
    }

    /**
     * Connects the queue: the Queue module's, called once per boot,
     * before any `events()` hook runs. From here a queued listener can be
     * registered, and its deliveries are queued through `queue`. Without
     * it, registering one fails the boot. Refused a second time.
     */
    public connectQueuedDelivery(queue: QueuedListenerQueue): void
    {
        if (this.queuedDeliveryConnected)
        {
            throw new EventDispatcherWiringError("queued-delivery-already-connected");
        }

        this.queuedDeliveryConnected = true;
        this.registry.connectQueue(queue);
    }

    /**
     * Hands a framework module the one path that delivers a framework
     * event: called in the module's `register()`, as many times as there
     * are modules with events of their own. Refused once
     * `closeFrameworkEvents()` has run, which the kernel calls before any
     * application code loads.
     */
    public connectFrameworkEvents(): FrameworkEventDispatcher
    {
        if (this.frameworkEventsClosed)
        {
            throw new EventDispatcherWiringError("framework-events-closed");
        }

        return new FrameworkEventDispatcher({
            deliver: async (event) => await this.deliverFrameworkEvent(event),
            nameOf: (event) => this.nameOf(event.constructor),
        });
    }

    /**
     * Closes `connectFrameworkEvents()` for the rest of the boot: the
     * kernel's, called once every framework module has registered. It
     * cannot be reopened.
     */
    public closeFrameworkEvents(): void
    {
        this.frameworkEventsClosed = true;
    }

    /**
     * Stops accepting events: the Events module's shutdown hook. Every
     * later dispatch and delivery is refused with
     * `EventDispatcherClosedError`.
     */
    public close(): void
    {
        this.closedAtShutdown = true;
    }

    private async deliver(event: DispatchableEvent, failureHandling: FailureHandling): Promise<void>
    {
        const eventClass = event.constructor as EventConstructor;
        const registrations = this.registrationsReachedBy(eventClass);

        if (registrations.length === 0)
        {
            return;
        }

        this.requireDeliverable(event, registrations);

        const chain = DispatchChain.current();

        if (chain.length >= DispatchChain.MAXIMUM_DISPATCH_DEPTH)
        {
            const recentChain = [...chain.slice(-EventDispatcher.RECENT_CHAIN_LENGTH), eventClass];

            throw new EventDispatchDepthExceededError(
                DispatchChain.MAXIMUM_DISPATCH_DEPTH,
                recentChain.map((chainedClass) => this.nameOf(chainedClass))
            );
        }

        await DispatchChain.run([...chain, eventClass], async () =>
        {
            for (const registration of registrations)
            {
                await this.runRegistration(registration, event, failureHandling);
            }
        });
    }

    private async runRegistration(registration: ListenerRegistration, event: DispatchableEvent, failureHandling: FailureHandling): Promise<void>
    {
        try
        {
            await this.invoke(registration, event, failureHandling);
        }
        catch (listenerFailure)
        {
            // A failure a nested after-commit delivery already wrapped
            // names its own listener; wrapping it again would name this one.
            if (failureHandling === "rethrow" || listenerFailure instanceof EventDeliveryFailedError)
            {
                throw listenerFailure;
            }

            throw new EventDeliveryFailedError(
                this.nameOf(event.constructor),
                this.describe(registration),
                EventDispatcher.describeFailure(listenerFailure),
                { cause: listenerFailure }
            );
        }
    }

    private async invoke(registration: ListenerRegistration, event: DispatchableEvent, failureHandling: FailureHandling): Promise<void>
    {
        switch (registration.kind)
        {
            case "listener-class":
            {
                const listener = await this.resolve(registration.listenerClass);

                await listener.handle(event);

                return;
            }
            case "queued-listener":
                await registration.queue.push(registration.listenerClass, event);

                return;
            case "closure":
                await registration.closure(event);

                return;
            case "subscriber":
            {
                const subscriber = await this.resolve(registration.subscriberClass);

                await registration.handler(subscriber, event);

                return;
            }
            case "publication":
            {
                const publishedEvent = registration.buildTarget(event);

                this.requireApplicationEvent(publishedEvent);

                await this.deliver(publishedEvent, failureHandling);

                return;
            }
        }
    }

    /**
     * What an event of `eventClass` is delivered to. A framework event is
     * never queued, so a queued listener it would reach through a class it
     * extends, such as one registered for `DispatchableEvent` itself, is
     * left out, and that is reported once per event class. One registered
     * for a framework event's own class fails the boot instead.
     */
    private registrationsReachedBy(eventClass: EventConstructor): readonly ListenerRegistration[]
    {
        const registrations = this.registry.listenersFor(eventClass);

        if (EventProtocol.isDispatchedByFramework(eventClass) === false)
        {
            return registrations;
        }

        const inProcessRegistrations = registrations.filter((registration) => registration.kind !== "queued-listener");

        if (inProcessRegistrations.length !== registrations.length)
        {
            this.reportQueuedListenersLeftOut(eventClass, registrations);
        }

        return inProcessRegistrations;
    }

    private reportQueuedListenersLeftOut(eventClass: EventConstructor, registrations: readonly ListenerRegistration[]): void
    {
        if (this.frameworkEventsReportedWithQueuedListeners.has(eventClass) || hasGlobalLogger() === false)
        {
            return;
        }

        this.frameworkEventsReportedWithQueuedListeners.add(eventClass);

        log().channel("Events").warn(
            "A framework event was not delivered to the queued listeners registered for a class it extends: a " +
            "framework event is never queued. Its other listeners ran. Register those queued listeners for " +
            "application events, or give the framework event a listener that runs in-process and queues a job. " +
            "This event class is reported once.",
            {
                event: this.nameOf(eventClass),
                queuedListeners: registrations
                    .filter((registration): registration is QueuedListenerRegistration => registration.kind === "queued-listener")
                    .map((registration) => this.nameOf(registration.listenerClass)),
            }
        );
    }

    /**
     * Delivers a framework event: the path behind every
     * `FrameworkEventDispatcher`, which catches and logs what this throws.
     */
    private async deliverFrameworkEvent(event: DispatchableEvent): Promise<void>
    {
        if (EventProtocol.isEvent(event) === false || EventProtocol.isDispatchedByFramework(event.constructor) === false)
        {
            throw new InvalidEventError(EventDispatcher.describeKind(event, "an event that is not a framework event"));
        }

        this.requireReadyAndNotShutDown(event);
        this.requireLiveScope(event, "dispatch");

        await this.deliver(event, "rethrow");
    }

    private async releaseDomainEvent(event: DispatchableEvent): Promise<void>
    {
        if (EventProtocol.isEvent(event) === false || EventProtocol.isReleasedByCommit(event.constructor) === false)
        {
            throw new InvalidEventError(EventDispatcher.describeKind(event, "an event that is not a domain event"));
        }

        this.refuseFrameworkEvent(event);

        if (this.releasedDomainEvents.has(event))
        {
            throw new DomainEventAlreadyReleasedError(this.nameOf(event.constructor));
        }

        this.requireReadyAndNotShutDown(event);
        this.requireLiveScope(event, "release");
        this.releasedDomainEvents.add(event);

        await this.deliver(event, "wrap");
    }

    private async deliverDeclaredEvent(event: DispatchableEvent): Promise<void>
    {
        this.requireApplicationEvent(event);
        this.requireReadyAndNotShutDown(event);
        this.requireLiveScope(event, "after-commit delivery");

        await this.deliver(event, "wrap");
    }

    /**
     * Every event passes the refusals `dispatch()` makes before any is
     * delivered, so a list holding one that would be refused delivers
     * none; then each is delivered in turn, as `dispatch()` delivers it.
     */
    private async dispatchDeclaredAtOnce(events: readonly unknown[]): Promise<void>
    {
        const checkedEvents: DispatchableEvent[] = [];

        for (const event of events)
        {
            this.requireApplicationEvent(event);
            this.requireReadyAndNotShutDown(event);
            this.requireLiveScope(event, "dispatch");
            this.requireDeliverable(event, this.registry.listenersFor(event.constructor as EventConstructor));
            checkedEvents.push(event);
        }

        for (const checkedEvent of checkedEvents)
        {
            await this.deliver(checkedEvent, "rethrow");
        }
    }

    private async resolve<InstanceType>(classToken: ServiceConstructor<InstanceType>): Promise<InstanceType>
    {
        const frame = RequestScope.currentFrame();

        if (frame === null)
        {
            return await this.container.resolve(classToken);
        }

        return await this.container.resolve(classToken, frame.requestScopedInstanceStore);
    }

    /** Refuses anything but an application event: a non-event, a framework event, or a domain event. */
    private requireApplicationEvent(event: unknown): asserts event is DispatchableEvent
    {
        if (EventProtocol.isEvent(event) === false)
        {
            throw new InvalidEventError(EventDispatcher.describeKind(event, "an object of a class that is not an event"));
        }

        this.refuseFrameworkEvent(event);

        if (EventProtocol.isReleasedByCommit(Reflect.get(event, "constructor")))
        {
            throw new DomainEventDispatchError(this.nameOf(Reflect.get(event, "constructor")));
        }
    }

    /**
     * Refuses one of the framework's own events, on a path application
     * code can reach. Called on the release path too: a class extending a
     * framework event could declare itself released by commits, and its
     * release would otherwise reach the framework event's listeners.
     */
    private refuseFrameworkEvent(event: object): void
    {
        const eventClass: unknown = Reflect.get(event, "constructor");

        if (EventProtocol.isDispatchedByFramework(eventClass))
        {
            throw new FrameworkEventDispatchError(this.nameOf(eventClass));
        }
    }

    /**
     * The refusals an event with listeners meets before any of them runs:
     * an object the ORM handed out held inside it, and, when one of its
     * listeners is queued, a domain event, or an event the queue could not
     * carry, refused by the queue with its own error. An event nothing
     * listens to is not looked at, so it costs nothing.
     *
     * An event a commit declares is checked twice, deliberately: once
     * before the commit sends any SQL, and again as its delivery starts.
     * An event is not frozen, so code can put a row into it between the
     * two, and only the second check would see it.
     */
    private requireDeliverable(event: DispatchableEvent, registrations: readonly ListenerRegistration[]): void
    {
        if (registrations.length === 0)
        {
            return;
        }

        this.requireNoRequestOwnedField(event);

        const queuedRegistration = registrations.find(
            (registration): registration is QueuedListenerRegistration => registration.kind === "queued-listener"
        );

        if (queuedRegistration === undefined)
        {
            return;
        }

        if (EventProtocol.isReleasedByCommit(event.constructor))
        {
            throw new QueuedDomainEventError(this.nameOf(event.constructor), this.nameOf(queuedRegistration.listenerClass));
        }

        queuedRegistration.queue.requireQueueableEvent(event);
    }

    /**
     * Refuses an event that holds an object the ORM handed out. An event
     * too large for the guard to walk whole passes: it is checked only as
     * far as the guard's limit, never failed for its size, and that is
     * logged at debug on the `Events` channel, so a check that stopped
     * short can be seen. With no logger bound, as in a unit test, nothing
     * is logged.
     */
    private requireNoRequestOwnedField(event: DispatchableEvent): void
    {
        const inspection = EventPayloadGuard.inspect(event);

        switch (inspection.outcome)
        {
            case "clean":
                return;
            case "limit-reached":
                this.reportCheckStoppedAtLimit(event, inspection.visitedObjectCount);

                return;
            case "request-owned":
                throw new EventPayloadError(this.nameOf(event.constructor), inspection.fieldPath);
        }
    }

    private reportCheckStoppedAtLimit(event: DispatchableEvent, visitedObjectCount: number): void
    {
        if (hasGlobalLogger() === false)
        {
            return;
        }

        log().channel("Events").debug(
            "An event was checked for objects the ORM handed out only as far as the check's limit: it holds more " +
            "objects than the check looks at, so the rest of it was not checked. It is delivered as usual. An " +
            "object the ORM handed out in the part not checked would be refused when another request reads it.",
            {
                event: this.nameOf(event.constructor),
                visitedObjectCount: visitedObjectCount,
                maximumVisitedObjects: EventPayloadGuard.MAXIMUM_VISITED_OBJECTS,
            }
        );
    }

    /**
     * Refuses an event before every module's `events()` hook has run,
     * while the listeners are not yet fixed, and once shutdown has
     * closed the dispatcher.
     */
    private requireReadyAndNotShutDown(event: DispatchableEvent): void
    {
        if (this.closedAtShutdown)
        {
            throw new EventDispatcherClosedError(this.nameOf(event.constructor));
        }

        if (this.registry.isOpen)
        {
            throw new EventDispatcherNotReadyError(this.nameOf(event.constructor));
        }
    }

    /**
     * Refuses an event from work that outlived its request, such as a
     * commit left unawaited that settled after the request did: its
     * listeners would run for a request that is over, and a listener
     * class would be resolved from its disposed store. `work` names
     * what was refused, in the message.
     */
    private requireLiveScope(event: DispatchableEvent, work: "dispatch" | "release" | "after-commit delivery"): void
    {
        const frame = RequestScope.currentFrame();

        if (frame !== null && frame.requestScopedInstanceStore.isDisposed)
        {
            throw new RequestScopeEndedError({
                serviceLabel: `The ${work} of ${this.nameOf(event.constructor)}`,
                access: "call",
            });
        }
    }

    /**
     * A class's name for a message: the one the source declares, read
     * from the container's class metadata, so a minified build still
     * prints it; otherwise its `displayName`, or its runtime name.
     */
    private nameOf(classValue: unknown): string
    {
        if (typeof classValue === "function")
        {
            const metadata = this.container.findClassMetadataByConstructor(classValue as ServiceConstructor);

            if (metadata !== null)
            {
                return metadata.className;
            }
        }

        return readConstructorName(classValue);
    }

    private describe(registration: ListenerRegistration): string
    {
        switch (registration.kind)
        {
            case "listener-class":
                return this.nameOf(registration.listenerClass);
            case "queued-listener":
                return `The queued delivery to ${this.nameOf(registration.listenerClass)}`;
            case "closure":
                return `The closure ${registration.origin.moduleLabel} registered (registration ${registration.origin.position})`;
            case "subscriber":
                return `${this.nameOf(registration.subscriberClass)}'s handler for ${this.nameOf(registration.eventClass)}`;
            case "publication":
                return `The publication of ${this.nameOf(registration.eventClass)} as ${this.nameOf(registration.targetClass)}`;
        }
    }

    /** A thrown value, by its class and message: never a value that is not an `Error`. */
    private static describeFailure(failure: unknown): string
    {
        if (failure instanceof Error)
        {
            return `${readConstructorName(failure.constructor)}: ${failure.message}`;
        }

        return `a thrown ${typeof failure}, not an Error`;
    }

    /** What a refused value was, by kind — never its value. */
    private static describeKind(value: unknown, objectDescription: string): string
    {
        if (value === null || value === undefined)
        {
            return String(value);
        }

        if (typeof value === "object")
        {
            return objectDescription;
        }

        return `a ${typeof value}`;
    }
}
