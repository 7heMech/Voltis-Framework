import { describe, expect, test } from "bun:test";

import { duplicateOf } from "@voltis/modules/Database/Orm/Helpers/duplicateOf";
import { ownsMany } from "@voltis/modules/Database/Orm/Helpers/ownsMany";
import { ownsOne } from "@voltis/modules/Database/Orm/Helpers/ownsOne";
import { parts } from "@voltis/modules/Database/Orm/Helpers/parts";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Entity } from "@voltis/modules/Domain/Entity";
import { Identity } from "@voltis/modules/Domain/Identity";
import type { OnePartOrNull } from "@voltis/modules/Database/Orm/Types/OnePartOrNull";
import type { PartsOf } from "@voltis/modules/Database/Orm/Types/PartsOf";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * How an aggregate repository's part declarations are typed. The third
 * generic types the parts object `toDomain()` receives, and the
 * `parts()` declaration must match it exactly, so a declaration that
 * misses, adds or mistypes a part — or reads another root, or is
 * declared over another table — does not compile. A part's `toRow()`
 * is the part table's insert shape without its via column, and nested
 * parts type the second argument of the part's own `toDomain()`. An
 * `ownsOne()` part's `children` returns one part or null — a list is
 * refused there, with a message naming the fix — and a duplicate
 * translation takes the repository's own root.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

const orders = table("orders", { id: idPrimaryKey(), reference: text() });
const orderLines = table("order_lines", {
    id: idPrimaryKey(),
    orderId: foreignId((): ReferencedColumn => orders.id),
    sku: text(),
    quantity: integer(),
});
const lineAdjustments = table("line_adjustments", {
    id: idPrimaryKey(),
    lineId: foreignId((): ReferencedColumn => orderLines.id),
    amount: integer(),
});
const shippingAddresses = table("shipping_addresses", {
    id: idPrimaryKey(),
    orderId: foreignId((): ReferencedColumn => orders.id),
    city: text(),
});
const payments = table("payments", { id: idPrimaryKey(), orderId: foreignId((): ReferencedColumn => orders.id), amount: integer() });

class Adjustment extends Entity<number>
{
    private readonly amount: number;

    private constructor(identity: Identity<number>, amount: number)
    {
        super(identity);
        this.amount = amount;
    }

    public static reconstitute(id: number, amount: number): Adjustment
    {
        return new Adjustment(Identity.of(id), amount);
    }

    public getAmount(): number
    {
        return this.amount;
    }
}

class OrderLine extends Entity<number>
{
    private readonly sku: string;
    private readonly adjustments: Adjustment[];

    private constructor(identity: Identity<number>, sku: string, adjustments: Adjustment[])
    {
        super(identity);
        this.sku = sku;
        this.adjustments = adjustments;
    }

    public static reconstitute(id: number, sku: string, adjustments: Adjustment[]): OrderLine
    {
        return new OrderLine(Identity.of(id), sku, adjustments);
    }

    public getSku(): string
    {
        return this.sku;
    }

    public getAdjustments(): readonly Adjustment[]
    {
        return this.adjustments;
    }
}

class Address extends Entity<number>
{
    private readonly city: string;

    private constructor(identity: Identity<number>, city: string)
    {
        super(identity);
        this.city = city;
    }

    public static reconstitute(id: number, city: string): Address
    {
        return new Address(Identity.of(id), city);
    }

    public getCity(): string
    {
        return this.city;
    }
}

class Payment extends Entity<number>
{
    private readonly amount: number;

    private constructor(identity: Identity<number>, amount: number)
    {
        super(identity);
        this.amount = amount;
    }

    public static reconstitute(id: number, amount: number): Payment
    {
        return new Payment(Identity.of(id), amount);
    }

    public getAmount(): number
    {
        return this.amount;
    }
}

class Order extends AggregateRoot<number>
{
    private readonly reference: string;
    private readonly lines: OrderLine[];
    private readonly address: Address | null;

    private constructor(identity: Identity<number>, reference: string, lines: OrderLine[], address: Address | null)
    {
        super(identity);
        this.reference = reference;
        this.lines = lines;
        this.address = address;
    }

    public static reconstitute(id: number, reference: string, lines: OrderLine[], address: Address | null): Order
    {
        return new Order(Identity.of(id), reference, lines, address);
    }

    public getReference(): string
    {
        return this.reference;
    }

    public getLines(): readonly OrderLine[]
    {
        return this.lines;
    }

    public getAddress(): Address | null
    {
        return this.address;
    }
}

type OrderParts = { readonly lines: OrderLine[]; readonly address: Address | null };

// --- the declarations every repository below reuses ---

const linesPart = ownsMany(orderLines, {
    via: orderLines.orderId,
    children: (order: Order) => order.getLines(),
    toDomain: (row, lineParts) => OrderLine.reconstitute(row.id, row.sku, lineParts.adjustments),
    toRow: (line) => ({ sku: line.getSku(), quantity: 1 }),
    parts: {
        adjustments: ownsMany(lineAdjustments, {
            via: lineAdjustments.lineId,
            children: (line: OrderLine) => line.getAdjustments(),
            toDomain: (row) => Adjustment.reconstitute(row.id, row.amount),
            toRow: (adjustment) => ({ amount: adjustment.getAmount() }),
        }),
    },
});

const addressPart = ownsOne(shippingAddresses, {
    via: shippingAddresses.orderId,
    children: (order: Order) => order.getAddress(),
    toDomain: (row) => Address.reconstitute(row.id, row.city),
    toRow: (address) => ({ city: address.getCity() }),
});

type _PartsOfMapsEachCardinality = [
    // An ownsMany() part arrives as an array, an ownsOne() part as one
    // part or null.
    Expect<Equal<PartsOf<{ lines: typeof linesPart; address: typeof addressPart }>, { readonly lines: OrderLine[]; readonly address: Address | null }>>,

    // What an ownsOne() part's `children` must return: the part or null,
    // and for a list, a message naming the fix.
    Expect<Equal<OnePartOrNull<Address>, Address | null>>,
    Expect<Equal<OnePartOrNull<OrderLine[]> extends `ownsOne() holds one part or none${string}` ? true : false, true>>,
];

// --- a declaration that matches the generic compiles ---

export class OrderRepository extends AggregateRepository<typeof orders, Order, OrderParts>
{
    protected readonly table = orders;
    protected override readonly parts = parts(orders, { lines: linesPart, address: addressPart });

    protected toDomain(row: InferRow<typeof orders>, orderParts: OrderParts): Order
    {
        return Order.reconstitute(row.id, row.reference, orderParts.lines, orderParts.address);
    }

    protected toRow(order: Order): InferInsert<typeof orders>
    {
        return { reference: order.getReference() };
    }
}

// --- an aggregate without parts leaves the generic off ---

export class PartlessOrderRepository extends AggregateRepository<typeof orders, Order>
{
    protected readonly table = orders;

    protected toDomain(row: InferRow<typeof orders>): Order
    {
        return Order.reconstitute(row.id, row.reference, [], null);
    }

    protected toRow(order: Order): InferInsert<typeof orders>
    {
        return { reference: order.getReference() };
    }
}

// --- declarations that do not match ---

export class MissingPartRepository extends AggregateRepository<typeof orders, Order, OrderParts>
{
    protected readonly table = orders;

    // @ts-expect-error — the generic names an `address` part the declaration leaves out.
    protected override readonly parts = parts(orders, { lines: linesPart });

    protected toDomain(row: InferRow<typeof orders>, orderParts: OrderParts): Order
    {
        return Order.reconstitute(row.id, row.reference, orderParts.lines, orderParts.address);
    }

    protected toRow(order: Order): InferInsert<typeof orders>
    {
        return { reference: order.getReference() };
    }
}

export class ExtraPartRepository extends AggregateRepository<typeof orders, Order, OrderParts>
{
    protected readonly table = orders;

    // @ts-expect-error — `payments` is a part the generic does not name.
    protected override readonly parts = parts(orders, {
        lines: linesPart,
        address: addressPart,
        payments: ownsMany(payments, {
            via: payments.orderId,
            children: (_order: Order): readonly Payment[] => [],
            toDomain: (row) => Payment.reconstitute(row.id, row.amount),
            toRow: (payment) => ({ amount: payment.getAmount() }),
        }),
    });

    protected toDomain(row: InferRow<typeof orders>, orderParts: OrderParts): Order
    {
        return Order.reconstitute(row.id, row.reference, orderParts.lines, orderParts.address);
    }

    protected toRow(order: Order): InferInsert<typeof orders>
    {
        return { reference: order.getReference() };
    }
}

export class MistypedPartRepository extends AggregateRepository<typeof orders, Order, OrderParts>
{
    protected readonly table = orders;

    // @ts-expect-error — the `lines` declared hold payments, where the generic holds order lines.
    protected override readonly parts = parts(orders, {
        lines: ownsMany(payments, {
            via: payments.orderId,
            children: (_order: Order): readonly Payment[] => [],
            toDomain: (row) => Payment.reconstitute(row.id, row.amount),
            toRow: (payment) => ({ amount: payment.getAmount() }),
        }),
        address: addressPart,
    });

    protected toDomain(row: InferRow<typeof orders>, orderParts: OrderParts): Order
    {
        return Order.reconstitute(row.id, row.reference, orderParts.lines, orderParts.address);
    }

    protected toRow(order: Order): InferInsert<typeof orders>
    {
        return { reference: order.getReference() };
    }
}

export class OtherRootRepository extends AggregateRepository<typeof orders, Order, OrderParts>
{
    protected readonly table = orders;

    // @ts-expect-error — `children` reads a payment, not the repository's root.
    protected override readonly parts = parts(orders, {
        lines: ownsMany(orderLines, {
            via: orderLines.orderId,
            children: (_payment: Payment): readonly OrderLine[] => [],
            toDomain: (row) => OrderLine.reconstitute(row.id, row.sku, []),
            toRow: (line) => ({ sku: line.getSku(), quantity: 1 }),
        }),
        address: addressPart,
    });

    protected toDomain(row: InferRow<typeof orders>, orderParts: OrderParts): Order
    {
        return Order.reconstitute(row.id, row.reference, orderParts.lines, orderParts.address);
    }

    protected toRow(order: Order): InferInsert<typeof orders>
    {
        return { reference: order.getReference() };
    }
}

export class OtherTableRepository extends AggregateRepository<typeof orders, Order, OrderParts>
{
    protected readonly table = orders;

    // @ts-expect-error — the parts are declared over the payments table, not the repository's own.
    protected override readonly parts = parts(payments, { lines: linesPart, address: addressPart });

    protected toDomain(row: InferRow<typeof orders>, orderParts: OrderParts): Order
    {
        return Order.reconstitute(row.id, row.reference, orderParts.lines, orderParts.address);
    }

    protected toRow(order: Order): InferInsert<typeof orders>
    {
        return { reference: order.getReference() };
    }
}

export class MistypedToDomainRepository extends AggregateRepository<typeof orders, Order, OrderParts>
{
    protected readonly table = orders;
    protected override readonly parts = parts(orders, { lines: linesPart, address: addressPart });

    // @ts-expect-error — the parameter's `lines` hold payments, the generic's order lines.
    protected toDomain(row: InferRow<typeof orders>, orderParts: { readonly lines: Payment[]; readonly address: Address | null }): Order
    {
        return Order.reconstitute(row.id, row.reference, [], orderParts.address);
    }

    protected toRow(order: Order): InferInsert<typeof orders>
    {
        return { reference: order.getReference() };
    }
}

export class OtherEntityTranslationRepository extends AggregateRepository<typeof orders, Order, OrderParts>
{
    protected readonly table = orders;
    protected override readonly parts = parts(orders, { lines: linesPart, address: addressPart });

    // @ts-expect-error — a translation receives the repository's own root, never another entity.
    protected override readonly duplicates = [duplicateOf(orders.reference, (_payment: Payment) => new Error("taken"))];

    protected toDomain(row: InferRow<typeof orders>, orderParts: OrderParts): Order
    {
        return Order.reconstitute(row.id, row.reference, orderParts.lines, orderParts.address);
    }

    protected toRow(order: Order): InferInsert<typeof orders>
    {
        return { reference: order.getReference() };
    }
}

// @ts-expect-error — only an aggregate root has a repository; an order line is reached through its order.
export abstract class OrderLineRepository extends AggregateRepository<typeof orderLines, OrderLine> {}

// --- a part's own mapping ---

function partMappingNegatives(): void
{
    ownsMany(orderLines, {
        via: orderLines.orderId,
        children: (order: Order) => order.getLines(),
        toDomain: (row) => OrderLine.reconstitute(row.id, row.sku, []),
        // @ts-expect-error — `sku` is a text column.
        toRow: (line) => ({ sku: line.hasId() ? 1 : 2, quantity: 1 }),
    });

    ownsMany(orderLines, {
        via: orderLines.orderId,
        children: (order: Order) => order.getLines(),
        toDomain: (row) => OrderLine.reconstitute(row.id, row.sku, []),
        // @ts-expect-error — `quantity` is NOT NULL without a default, so the write shape needs it.
        toRow: (line) => ({ sku: line.getSku() }),
    });

    // The part type is read from `children`, so after the refusal there,
    // which names the fix, `toDomain` and `toRow` are refused against a
    // part that is a list.
    ownsOne(orderLines, {
        via: orderLines.orderId,
        // @ts-expect-error — an ownsOne() part is one part or null, never a list: refused here, in words.
        children: (order: Order) => order.getLines(),
        // @ts-expect-error — follow-on: one order line is not the list `children` returned.
        toDomain: (row) => OrderLine.reconstitute(row.id, row.sku, []),
        // @ts-expect-error — follow-on: a list has no `getSku()`.
        toRow: (line) => ({ sku: line.getSku(), quantity: 1 }),
    });

    ownsMany(orderLines, {
        via: orderLines.orderId,
        children: (order: Order) => order.getLines(),
        toDomain: (row) => OrderLine.reconstitute(row.id, row.sku, []),
        toRow: (line) => ({ sku: line.getSku(), quantity: 1 }),
        parts: {
            // @ts-expect-error — a nested part reads the part it is nested under, an order line, not a payment.
            adjustments: ownsMany(lineAdjustments, {
                via: lineAdjustments.lineId,
                children: (_payment: Payment): readonly Adjustment[] => [],
                toDomain: (row) => Adjustment.reconstitute(row.id, row.amount),
                toRow: (adjustment) => ({ amount: adjustment.getAmount() }),
            }),
        },
    });

    ownsMany(orderLines, {
        // @ts-expect-error — the via column must be a column of the part's own table.
        via: shippingAddresses.orderId,
        children: (order: Order) => order.getLines(),
        toDomain: (row) => OrderLine.reconstitute(row.id, row.sku, []),
        toRow: (line) => ({ sku: line.getSku(), quantity: 1 }),
    });
}

describe("the aggregate repository's part typing", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded
        // and consumes each matrix so `noUnusedLocals` keeps them
        // honest. `bun run typecheck` is what enforces the pins.
        const partsOfMapsEachCardinality: _PartsOfMapsEachCardinality = [true, true, true];

        expect(partsOfMapsEachCardinality).not.toContain(false);
        expect(typeof partMappingNegatives).toBe("function");
    });
});
