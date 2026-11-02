import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Clock, Instant } from "@voltis/modules/DateTime/main";
import { AggregateRoot, DomainEvent, Identity } from "@voltis/modules/Domain/main";

/**
 * An aggregate root records the domain events its changes raise, and
 * hands them over oldest first when they are pulled, keeping none, so
 * no event is handed over twice.
 */

class OrderPlaced extends DomainEvent
{
    public readonly orderNumber: string;

    public constructor(orderNumber: string)
    {
        super();
        this.orderNumber = orderNumber;
    }
}

class OrderShipped extends DomainEvent
{
    public readonly orderNumber: string;

    public constructor(orderNumber: string)
    {
        super();
        this.orderNumber = orderNumber;
    }
}

class Order extends AggregateRoot<number>
{
    private readonly orderNumber: string;

    private constructor(identity: Identity<number>, orderNumber: string)
    {
        super(identity);
        this.orderNumber = orderNumber;
    }

    public static place(orderNumber: string): Order
    {
        const order = new Order(Identity.pending(), orderNumber);

        order.addDomainEvent(new OrderPlaced(orderNumber));

        return order;
    }

    public static reconstitute(id: number, orderNumber: string): Order
    {
        return new Order(Identity.of(id), orderNumber);
    }

    public ship(): void
    {
        this.addDomainEvent(new OrderShipped(this.orderNumber));
    }
}

/** The order number and kind of each event, as a test reads them. */
function describeEvents(events: readonly DomainEvent[]): readonly string[]
{
    return events.map((event) =>
    {
        if (event instanceof OrderPlaced)
        {
            return `placed ${event.orderNumber}`;
        }
        else if (event instanceof OrderShipped)
        {
            return `shipped ${event.orderNumber}`;
        }

        return "an unexpected event";
    });
}

beforeEach(() => {
    // Every event reads the clock; frozen, so no case depends on wall time.
    Clock.freeze(Instant.fromIso("2026-10-21T09:30:00.000Z"));
});

afterEach(() => {
    Clock.restore();
});

describe("AggregateRoot.pullDomainEvents()", () => {
    test("hands over the recorded events oldest first", () => {
        const order = Order.place("A-1");

        order.ship();

        expect(describeEvents(order.pullDomainEvents())).toEqual(["placed A-1", "shipped A-1"]);
    });

    test("keeps none: the next pull is empty until another event is recorded", () => {
        const order = Order.place("A-1");

        order.pullDomainEvents();

        expect(order.pullDomainEvents()).toEqual([]);

        order.ship();

        expect(describeEvents(order.pullDomainEvents())).toEqual(["shipped A-1"]);
    });

    test("an event recorded after a pull goes to the next pull, leaving the list already handed over as it was", () => {
        const order = Order.place("A-1");
        const firstPull = order.pullDomainEvents();

        order.ship();

        expect(describeEvents(firstPull)).toEqual(["placed A-1"]);
        expect(describeEvents(order.pullDomainEvents())).toEqual(["shipped A-1"]);
    });

    test("an aggregate that recorded nothing hands over an empty list", () => {
        expect(Order.reconstitute(7, "A-7").pullDomainEvents()).toEqual([]);
    });

    test("each aggregate keeps its own events", () => {
        const first = Order.place("A-1");
        const second = Order.place("B-2");

        second.ship();

        expect(describeEvents(first.pullDomainEvents())).toEqual(["placed A-1"]);
        expect(describeEvents(second.pullDomainEvents())).toEqual(["placed B-2", "shipped B-2"]);
    });
});
