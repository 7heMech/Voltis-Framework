import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";
import type { ListenerRegistry } from "@voltis/modules/Events/ListenerRegistry";
import type { EventConstructor } from "@voltis/modules/Events/Types/EventConstructor";
import type { RegistrationOrigin } from "@voltis/modules/Events/Types/RegistrationOrigin";
import type { SubscriptionHandler } from "@voltis/modules/Events/Types/SubscriptionHandler";

/**
 * What a subscriber's static `subscribe()` receives: one `on()` per
 * event the subscriber handles, each with a handler typed for it.
 *
 * ```ts
 * public static subscribe(events: SubscriptionRegistrar<AccountNotifications>): void
 * {
 *     events.on(UserRegisteredEvent, (notifications, event) => notifications.sendWelcome(event));
 * }
 * ```
 *
 * The handler receives the subscriber, resolved from the container for
 * each dispatch, and the event, typed as the class it is declared for —
 * so a wrong event, a renamed method or a mismatched parameter fails to
 * compile.
 */
export class SubscriptionRegistrar<SubscriberType extends object>
{
    public static readonly displayName: string = "SubscriptionRegistrar";

    private readonly registry: ListenerRegistry;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- `any[]`: the container injects the subscriber's constructor dependencies.
    private readonly subscriberClass: new (...args: any[]) => SubscriberType;

    private readonly nextOrigin: () => RegistrationOrigin;

    private declaredHandlerCount: number = 0;

    public constructor(
        registry: ListenerRegistry,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above.
        subscriberClass: new (...args: any[]) => SubscriberType,
        nextOrigin: () => RegistrationOrigin
    )
    {
        this.registry = registry;
        this.subscriberClass = subscriberClass;
        this.nextOrigin = nextOrigin;
    }

    /** How many handlers `subscribe()` has declared so far. */
    public get handlerCount(): number
    {
        return this.declaredHandlerCount;
    }

    /** Declares the subscriber's handler for `eventClass`. */
    public on<EventType extends DispatchableEvent>(
        eventClass: EventConstructor<EventType>,
        handler: SubscriptionHandler<SubscriberType, EventType>
    ): void
    {
        this.registry.addSubscriberHandler(eventClass, this.subscriberClass, handler, this.nextOrigin());
        this.declaredHandlerCount += 1;
    }
}
