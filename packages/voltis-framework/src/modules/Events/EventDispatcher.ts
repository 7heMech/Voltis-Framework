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
import { InvalidEventError } from "@voltis/modules/Events/Errors/InvalidEventError";
import { EventProtocol } from "@voltis/modules/Events/EventProtocol";
import { DispatchChain } from "@voltis/modules/Events/Internal/DispatchChain";
import { ListenerRegistrationWindow } from "@voltis/modules/Events/ListenerRegistrationWindow";
import { ListenerRegistry } from "@voltis/modules/Events/ListenerRegistry";
import type { EventConstructor } from "@voltis/modules/Events/Types/EventConstructor";
import type { ListenerRegistration } from "@voltis/modules/Events/Types/ListenerRegistration";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";

/**
 * How a delivery treats a listener's failure: `rethrow` hands the
 * listener's own error to the caller of `dispatch()`; `wrap` rethrows
 * it as `EventDeliveryFailedError`, for a delivery that runs after its
 * commit has stood.
 */
type FailureHandling = "rethrow" | "wrap";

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
 * scope, so it may inject request-scoped services. The first listener
 * to fail stops the dispatch, and its error is rethrown as it is, so an
 * exception handler still matches it.
 *
 * Refused, before any listener runs: something that is not an event
 * (`InvalidEventError`); a domain event, which only the commit that
 * writes its aggregate releases (`DomainEventDispatchError`); a
 * dispatch before every module's `events()` hook has run
 * (`EventDispatcherNotReadyError`) or after the dispatcher closed at
 * shutdown (`EventDispatcherClosedError`); one from work whose request
 * scope has ended (`RequestScopeEndedError`); and one nested more than
 * `DispatchChain.MAXIMUM_DISPATCH_DEPTH` deep inside other deliveries
 * (`EventDispatchDepthExceededError`), almost always a cycle.
 *
 * One dispatcher serves the application, built fresh on every boot,
 * and is reached through the container, the `Events` facade or the
 * `events()` helper. Its two framework seams, `openRegistration()` and
 * `connectUnitOfWork()`, are the boot's own wiring, each called once.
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

        return new CommittedEventDelivery(
            async (event) => await this.releaseDomainEvent(event),
            async (event) => await this.deliverDeclaredEvent(event),
            async (events) => await this.dispatchDeclaredAtOnce(events),
            (event) =>
            {
                this.requireApplicationEvent(event);
            }
        );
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

    // TODO: queued delivery — a listener marked to run on the queue is
    // handed to the Jobs module instead of being invoked here.
    private async deliver(event: DispatchableEvent, failureHandling: FailureHandling): Promise<void>
    {
        const eventClass = event.constructor as EventConstructor;
        const registrations = this.registry.listenersFor(eventClass);

        if (registrations.length === 0)
        {
            return;
        }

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

    private async releaseDomainEvent(event: DispatchableEvent): Promise<void>
    {
        if (EventProtocol.isEvent(event) === false || EventProtocol.isReleasedByCommit(event.constructor) === false)
        {
            throw new InvalidEventError(EventDispatcher.describeKind(event, "an event that is not a domain event"));
        }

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

    /** Refuses anything but an application event: a non-event, or a domain event. */
    private requireApplicationEvent(event: unknown): asserts event is DispatchableEvent
    {
        if (EventProtocol.isEvent(event) === false)
        {
            throw new InvalidEventError(EventDispatcher.describeKind(event, "an object of a class that is not an event"));
        }

        if (EventProtocol.isReleasedByCommit(Reflect.get(event, "constructor")))
        {
            throw new DomainEventDispatchError(this.nameOf(Reflect.get(event, "constructor")));
        }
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
            throw new RequestScopeEndedError({ serviceLabel: `The ${work} of ${this.nameOf(event.constructor)}` });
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
