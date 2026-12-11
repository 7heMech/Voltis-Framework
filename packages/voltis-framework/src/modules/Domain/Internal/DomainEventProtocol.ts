import type { DomainEvent } from "#voltis/modules/Domain/DomainEvent";
import type { DomainEventHolder } from "#voltis/modules/Domain/Types/DomainEventHolder";
import type { EntityKey } from "#voltis/modules/Domain/Types/EntityKey";

/**
 * How the framework reads the domain events an aggregate holds when a
 * commit is planned, takes those events when the commit that writes the
 * aggregate releases them, puts them back when a rollback undoes that
 * commit, and stamps each event with the id of the aggregate that
 * recorded it, without either class exposing a method application code
 * could call by name.
 *
 * `AggregateRoot` implements the first three methods, and `DomainEvent`
 * the last two, keyed by these symbols. They are `Symbol.for` keys
 * deliberately, as `EntityIdentityProtocol`'s are: the framework bundle
 * and a dynamically-imported workspace copy must agree on one key,
 * which is also why `isHeldBy` checks for the methods rather than using
 * `instanceof`. A symbol-keyed method cannot arrive in data, and none
 * of these symbols is exported from `voltis/domain`: they are the
 * framework's to call.
 */
export class DomainEventProtocol
{
    /** Reads the events an aggregate holds. */
    public static readonly HELD: unique symbol = Symbol.for("voltis.framework.DomainEventProtocol.held");

    /** Takes given events from those an aggregate holds. */
    public static readonly TAKE: unique symbol = Symbol.for("voltis.framework.DomainEventProtocol.take");

    /** Puts taken events back in front of the events an aggregate holds. */
    public static readonly RESTORE: unique symbol = Symbol.for("voltis.framework.DomainEventProtocol.restore");

    /** Stamps an event with the id of the aggregate that recorded it. */
    public static readonly STAMP: unique symbol = Symbol.for("voltis.framework.DomainEventProtocol.stamp");

    /** Clears an event's stamp. */
    public static readonly UNSTAMP: unique symbol = Symbol.for("voltis.framework.DomainEventProtocol.unstamp");

    /**
     * Whether `value` holds domain events: an `AggregateRoot` from any
     * bundle copy.
     */
    public static isHeldBy(value: unknown): value is DomainEventHolder
    {
        if (typeof value !== "object" || value === null)
        {
            return false;
        }

        return typeof Reflect.get(value, DomainEventProtocol.HELD) === "function"
            && typeof Reflect.get(value, DomainEventProtocol.TAKE) === "function"
            && typeof Reflect.get(value, DomainEventProtocol.RESTORE) === "function";
    }

    /** The events `holder` holds now, oldest first, as a copy. */
    public static held(holder: DomainEventHolder): readonly DomainEvent[]
    {
        return holder[DomainEventProtocol.HELD]();
    }

    /**
     * Takes, from the events `holder` holds, those among `events` it
     * still holds, matched by identity, in the order it holds them; the
     * rest stay where they are.
     */
    public static take(holder: DomainEventHolder, events: readonly DomainEvent[]): readonly DomainEvent[]
    {
        return holder[DomainEventProtocol.TAKE](events);
    }

    /** Puts `events` back in front of the events `holder` holds, in order. */
    public static restore(holder: DomainEventHolder, events: readonly DomainEvent[]): void
    {
        holder[DomainEventProtocol.RESTORE](events);
    }

    /** Stamps `event` with the id of the aggregate that recorded it. */
    public static stamp(event: DomainEvent, aggregateId: EntityKey): void
    {
        event[DomainEventProtocol.STAMP](aggregateId);
    }

    /** Clears `event`'s stamp, when the release that stamped it is undone. */
    public static unstamp(event: DomainEvent): void
    {
        event[DomainEventProtocol.UNSTAMP]();
    }
}
