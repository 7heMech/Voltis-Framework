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
 * by name: count, take and restore on the aggregate, stamp and unstamp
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
}

/** The references of the events an order holds, oldest first, read without taking them. */
function referencesHeldBy(order: Order): readonly string[]
{
    const held = DomainEventProtocol.take(order, Number.MAX_SAFE_INTEGER);

    DomainEventProtocol.restore(order, held);

    return held.map((event) => (event as OrderPlaced).reference);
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
        expect(DomainEventProtocol.isHeldBy({ count: (): number => 0 })).toBe(false);
        expect(DomainEventProtocol.isHeldBy(null)).toBe(false);
    });

    test("count() is how many events the aggregate holds", () => {
        expect(DomainEventProtocol.count(Order.place("order-1"))).toBe(0);
        expect(DomainEventProtocol.count(Order.place("order-1", "A", "B"))).toBe(2);
    });

    test("take() takes the oldest events first, at most the count asked for, and leaves the rest", () => {
        const order = Order.place("order-1", "A", "B", "C");

        const taken = DomainEventProtocol.take(order, 2);

        expect(taken.map((event) => (event as OrderPlaced).reference)).toEqual(["A", "B"]);
        expect(referencesHeldBy(order)).toEqual(["C"]);
    });

    test("take() of more than the aggregate holds takes every event, and of zero takes none", () => {
        const order = Order.place("order-1", "A");

        expect(DomainEventProtocol.take(order, 0)).toEqual([]);
        expect(DomainEventProtocol.take(order, 5).map((event) => (event as OrderPlaced).reference)).toEqual(["A"]);
        expect(DomainEventProtocol.count(order)).toBe(0);
    });

    test("restore() puts taken events back in front of any recorded since, in their order", () => {
        const order = Order.place("order-1", "A", "B");
        const taken = DomainEventProtocol.take(order, 2);

        order.record("C");
        DomainEventProtocol.restore(order, taken);

        expect(referencesHeldBy(order)).toEqual(["A", "B", "C"]);
    });

    test("pullDomainEvents() takes every event out, so none is left for a commit to take", () => {
        const order = Order.place("order-1", "A", "B");

        expect(order.pullDomainEvents().map((event) => (event as OrderPlaced).reference)).toEqual(["A", "B"]);
        expect(DomainEventProtocol.count(order)).toBe(0);
        expect(order.pullDomainEvents()).toEqual([]);
    });

    test("the protocol's methods are keyed by Symbol.for symbols, so another copy of the framework reaches the same methods", () => {
        const order = Order.place("order-1", "A");
        const countThroughTheKey = Reflect.get(order, Symbol.for("voltis.framework.DomainEventProtocol.count")) as () => number;

        expect(countThroughTheKey.call(order)).toBe(1);
    });
});
