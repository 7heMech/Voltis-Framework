import type { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";
import type { ListenerRegistry } from "#voltis/modules/Events/ListenerRegistry";
import type { EventConstructor } from "#voltis/modules/Events/Types/EventConstructor";
import type { PublishableEventClass } from "#voltis/modules/Events/Types/PublishableEventClass";
import type { RegistrationOrigin } from "#voltis/modules/Events/Types/RegistrationOrigin";

/**
 * What a publisher's static `publish()` receives: one `publish()` per
 * domain event the module makes public, naming the application event
 * that publishes it.
 *
 * ```ts
 * public static publish(events: PublicationRegistrar): void
 * {
 *     events.publish(OrderPlaced, OrderPlacedEvent);
 *     events.publish(OrderShipped, OrderShippedEvent);
 * }
 * ```
 *
 * Typed as a module's inline `events.publish(OrderPlaced,
 * OrderPlacedEvent)` is, and registered the same way: the application
 * event's static `from()` must accept the domain event.
 */
export class PublicationRegistrar
{
    public static readonly displayName: string = "PublicationRegistrar";

    private readonly registry: ListenerRegistry;

    private readonly nextOrigin: () => RegistrationOrigin;

    private declaredPublicationCount: number = 0;

    public constructor(registry: ListenerRegistry, nextOrigin: () => RegistrationOrigin)
    {
        this.registry = registry;
        this.nextOrigin = nextOrigin;
    }

    /** How many publications `publish()` has declared so far. */
    public get publicationCount(): number
    {
        return this.declaredPublicationCount;
    }

    /**
     * Publishes `sourceClass`, a domain event, as `targetClass`: once a
     * commit releases the domain event, `targetClass.from()` builds the
     * application event, which is delivered to its own listeners. It is
     * a new event, with its own `eventId` and `occurredAt`.
     */
    public publish<SourceEventType extends DispatchableEvent, TargetEventType extends DispatchableEvent>(
        sourceClass: EventConstructor<SourceEventType>,
        targetClass: PublishableEventClass<SourceEventType, TargetEventType>
    ): void
    {
        this.registry.addPublication(sourceClass, targetClass, this.nextOrigin());
        this.declaredPublicationCount += 1;
    }
}
