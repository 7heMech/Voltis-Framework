import { EventProtocol } from "@voltis/modules/Events/EventProtocol";

/**
 * The base of a publisher: one class that declares every domain event
 * its module makes public, and the application event that publishes
 * each. Its static `publish()` declares them:
 *
 * ```ts
 * public static publish(events: PublicationRegistrar): void
 * {
 *     events.publish(OrderPlaced, OrderPlacedEvent);
 *     events.publish(OrderShipped, OrderShippedEvent);
 * }
 * ```
 *
 * A module registers it in its `events()` hook —
 * `events.publish(OrdersPublisher)` — beside, or instead of, inline
 * `events.publish(OrderPlaced, OrderPlacedEvent)` calls. It is only
 * read, never instantiated, so it takes no dependencies. Userland
 * extends it through the app's `shared/Application/Events/Publisher`
 * base.
 */
export abstract class Publisher
{
    public static readonly displayName: string = "Publisher";

    public static readonly [EventProtocol.PUBLISHER_BRAND]: true = true;
}
