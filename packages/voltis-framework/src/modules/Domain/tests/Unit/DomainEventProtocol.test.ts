import { describe, expect, test } from "bun:test";

import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { DomainEvent } from "@voltis/modules/Domain/DomainEvent";
import { DomainEventNotReleasedError } from "@voltis/modules/Domain/Errors/DomainEventNotReleasedError";
import { Identity } from "@voltis/modules/Domain/Identity";
import { DomainEventProtocol } from "@voltis/modules/Domain/Internal/DomainEventProtocol";
import { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";
import { EventProtocol } from "@voltis/modules/Events/EventProtocol";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * How a commit reaches an aggregate's domain events without the
 * aggregate or the event exposing a method application code could call
 * by name: held, take and restore on the aggregate, stamp and unstamp
 * on the event, each keyed by a `Symbol.for` symbol. Outside any
 * request, so these aggregates are plain objects.
 */

class OrderPlaced extends DomainEvent
{
    public constructor(public readonly reference: string)
    {
        super();
    }
}

class Order extends AggregateRoot<string>
{
    private constructor(identity: Identity<string>)
    {
        super(identity);
    }

    public static place(id: string, ...references: readonly string[]): Order
    {
        const order = new Order(Identity.of(id));

        for (const reference of references)
        {
            order.addDomainEvent(new OrderPlaced(reference));
        }

        return order;
    }

    public record(reference: string): void
    {
        this.addDomainEvent(new OrderPlaced(reference));
    }

    public recordEvent(event: OrderPlaced): void
    {
        this.addDomainEvent(event);
    }
}

/** The references of the events an order holds, oldest first, read without taking them. */
function referencesHeldBy(order: Order): readonly string[]
{
    return DomainEventProtocol.held(order).map((event) => (event as OrderPlaced).reference);
}

/** The references of `events`, in their order. */
function referencesOf(events: readonly DomainEvent[]): readonly string[]
{
    return events.map((event) => (event as OrderPlaced).reference);
}

describe("DomainEvent", () => {
    test("a domain event is an event released by commits, so dispatch() refuses it", () => {
        expect(new OrderPlaced("A-1")).toBeInstanceOf(DispatchableEvent);
        expect(EventProtocol.isReleasedByCommit(OrderPlaced)).toBe(true);
        expect(EventProtocol.isReleasedByCommit(DomainEvent)).toBe(true);
    });

    test("getAggregateId() before a commit has released the event throws, naming the event", () => {
        const refusal = FailureCapture.thrown(() => new OrderPlaced("A-1").getAggregateId(), DomainEventNotReleasedError);

        expect(refusal.eventName).toBe("OrderPlaced");
        expect(refusal.code).toBe("domain-event-not-released");
    });

    test("a stamp sets the aggregate id getAggregateId() reads, and an unstamp clears it again", () => {
        const event = new OrderPlaced("A-1");

        DomainEventProtocol.stamp(event, "order-7");

        expect(event.getAggregateId()).toBe("order-7");

        DomainEventProtocol.unstamp(event);

        expect(() => event.getAggregateId()).toThrow(DomainEventNotReleasedError);
    });

    test("a numeric aggregate id is kept as the number it is", () => {
        const event = new OrderPlaced("A-1");

        DomainEventProtocol.stamp(event, 42);

        expect(event.getAggregateId()).toBe(42);
    });

    test("an event the application froze is still stamped: the id is held beside it, never written onto it", () => {
        const event = Object.freeze(new OrderPlaced("A-1"));

        DomainEventProtocol.stamp(event, "order-7");

        expect(event.getAggregateId()).toBe("order-7");
        expect(Object.keys(event)).not.toContain("aggregateId");
    });

    test("a stamp belongs to one event: stamping one leaves another of the same class unstamped", () => {
        const stamped = new OrderPlaced("A-1");
        const unstamped = new OrderPlaced("A-2");

        DomainEventProtocol.stamp(stamped, "order-7");

        expect(() => unstamped.getAggregateId()).toThrow(DomainEventNotReleasedError);
    });
});

describe("AggregateRoot's domain event protocol", () => {
    test("an aggregate root holds domain events under the protocol, and a plain object does not", () => {
        expect(DomainEventProtocol.isHeldBy(Order.place("order-1"))).toBe(true);
        expect(DomainEventProtocol.isHeldBy({ held: (): readonly DomainEvent[] => [] })).toBe(false);
        expect(DomainEventProtocol.isHeldBy(null)).toBe(false);
    });

    test("held() is a copy of the events the aggregate holds, oldest first: changing it changes nothing the aggregate holds", () => {
        const order = Order.place("order-1", "A", "B");
        const held = DomainEventProtocol.held(order) as DomainEvent[];

        expect(DomainEventProtocol.held(Order.place("order-1"))).toEqual([]);
        expect(referencesOf(held)).toEqual(["A", "B"]);

        held.pop();

        expect(referencesHeldBy(order)).toEqual(["A", "B"]);
    });

    test("take() takes the events it is given, by identity, in the order the aggregate holds them, and leaves the rest", () => {
        const order = Order.place("order-1", "A", "B", "C");
        const [eventA, , eventC] = DomainEventProtocol.held(order);

        const taken = DomainEventProtocol.take(order, [eventC!, eventA!]);

        expect(referencesOf(taken)).toEqual(["A", "C"]);
        expect(referencesHeldBy(order)).toEqual(["B"]);
    });

    test("take() matches by identity, never by value: an equal event the aggregate does not hold is not taken", () => {
        const order = Order.place("order-1", "A");

        expect(DomainEventProtocol.take(order, [new OrderPlaced("A")])).toEqual([]);
        expect(referencesHeldBy(order)).toEqual(["A"]);
    });

    test("take() skips an event the aggregate no longer holds, and takes none of those recorded since it was given", () => {
        const order = Order.place("order-1", "A", "B");
        const captured = DomainEventProtocol.held(order);

        order.pullDomainEvents();
        order.record("C");

        expect(DomainEventProtocol.take(order, captured)).toEqual([]);
        expect(referencesHeldBy(order)).toEqual(["C"]);
    });

    test("take() of an event recorded twice takes it as often as it is given, and of nothing takes nothing", () => {
        const order = Order.place("order-1");
        const repeated = new OrderPlaced("A");

        order.recordEvent(repeated);
        order.recordEvent(repeated);

        expect(DomainEventProtocol.take(order, [])).toEqual([]);
        expect(DomainEventProtocol.take(order, [repeated])).toEqual([repeated]);
        expect(DomainEventProtocol.held(order)).toEqual([repeated]);
        expect(DomainEventProtocol.take(order, [repeated, repeated])).toEqual([repeated]);
        expect(DomainEventProtocol.held(order)).toEqual([]);
    });

    test("restore() puts taken events back in front of any recorded since, in their order", () => {
        const order = Order.place("order-1", "A", "B");
        const taken = DomainEventProtocol.take(order, DomainEventProtocol.held(order));

        order.record("C");
        DomainEventProtocol.restore(order, taken);

        expect(referencesHeldBy(order)).toEqual(["A", "B", "C"]);
    });

    test("pullDomainEvents() takes every event out, so none is left for a commit to take", () => {
        const order = Order.place("order-1", "A", "B");

        expect(referencesOf(order.pullDomainEvents())).toEqual(["A", "B"]);
        expect(DomainEventProtocol.held(order)).toEqual([]);
        expect(order.pullDomainEvents()).toEqual([]);
    });

    test("the protocol's methods are keyed by Symbol.for symbols, so another copy of the framework reaches the same methods", () => {
        const order = Order.place("order-1", "A");
        const heldThroughTheKey = Reflect.get(order, Symbol.for("voltis.framework.DomainEventProtocol.held")) as () => readonly DomainEvent[];

        expect(referencesOf(heldThroughTheKey.call(order))).toEqual(["A"]);
    });
});
