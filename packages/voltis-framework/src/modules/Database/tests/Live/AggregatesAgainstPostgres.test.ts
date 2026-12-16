import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { UniqueViolationError } from "#voltis/modules/Database/Errors/UniqueViolationError";
import { db } from "#voltis/modules/Database/Helpers/db";
import { duplicateOf } from "#voltis/modules/Database/Orm/Helpers/duplicateOf";
import { ownsMany } from "#voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "#voltis/modules/Database/Orm/Helpers/parts";
import { AggregateRepository } from "#voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { softDeletes } from "#voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { uuid } from "#voltis/modules/Database/Schema/Helpers/uuid";
import { AggregateRoot } from "#voltis/modules/Domain/AggregateRoot";
import { Entity } from "#voltis/modules/Domain/Entity";
import { Identity } from "#voltis/modules/Domain/Identity";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { backendCount } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { LiveUnitOfWork } from "#voltis/modules/Testing/Internal/Database/LiveUnitOfWork";
import type { InferInsert } from "#voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "#voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { DriverConnection } from "#voltis/modules/Database/Drivers/DriverConnection";
import type { LiveManagerOptions } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";

/**
 * Aggregate repositories against a real PostgreSQL server: roots read
 * on the write side, their parts loaded in key order, written after
 * and deleted before their root under real foreign keys, a duplicate
 * translated by the constraint name the server reports, a real
 * serialisation failure retried with each attempt's keys, a
 * soft-delete part table filtered by the server, a root referencing
 * another new root's id, and an id spelled another way the server reads.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "aggregates" });

const orders = table("voltis_live_agg_orders", { id: idPrimaryKey(), reference: text().unique() });
const orderLines = table("voltis_live_agg_order_lines", {
    id: idPrimaryKey(),
    orderId: foreignId((): ReferencedColumn => orders.id),
    sku: text(),
    quantity: integer(),
});
const invoices = table("voltis_live_agg_invoices", { id: idPrimaryKey(), number: text() });
const invoiceLines = table("voltis_live_agg_invoice_lines", {
    id: idPrimaryKey(),
    invoiceId: foreignId((): ReferencedColumn => invoices.id),
    label: text(),
    ...softDeletes(),
}, { softDeletes: true });
const invoiceLineNotes = table("voltis_live_agg_invoice_line_notes", {
    id: idPrimaryKey(),
    lineId: foreignId((): ReferencedColumn => invoiceLines.id),
    body: text(),
});
const customers = table("voltis_live_agg_customers", { id: idPrimaryKey(), name: text() });
const purchases = table("voltis_live_agg_purchases", {
    id: idPrimaryKey(),
    customerId: foreignId((): ReferencedColumn => customers.id),
    reference: text(),
});
const badges = table("voltis_live_agg_badges", { id: uuid().primaryKey(), label: text() });

class OrderLine extends Entity<number>
{
    private readonly sku: string;
    private readonly quantity: number;

    private constructor(identity: Identity<number>, sku: string, quantity: number)
    {
        super(identity);
        this.sku = sku;
        this.quantity = quantity;
    }

    public static create(sku: string, quantity: number): OrderLine
    {
        return new OrderLine(Identity.pending(), sku, quantity);
    }

    public static reconstitute(id: number, sku: string, quantity: number): OrderLine
    {
        return new OrderLine(Identity.of(id), sku, quantity);
    }

    public getSku(): string
    {
        return this.sku;
    }

    public getQuantity(): number
    {
        return this.quantity;
    }
}

class Order extends AggregateRoot<number>
{
    private readonly reference: string;
    private readonly lines: OrderLine[];

    private constructor(identity: Identity<number>, reference: string, lines: OrderLine[])
    {
        super(identity);
        this.reference = reference;
        this.lines = lines;
    }

    public static create(reference: string): Order
    {
        return new Order(Identity.pending(), reference, []);
    }

    public static reconstitute(id: number, reference: string, lines: OrderLine[]): Order
    {
        return new Order(Identity.of(id), reference, lines);
    }

    public getReference(): string
    {
        return this.reference;
    }

    public getLines(): readonly OrderLine[]
    {
        return this.lines;
    }

    public addLine(line: OrderLine): void
    {
        this.lines.push(line);
    }
}

class InvoiceLineNote extends Entity<number>
{
    private readonly body: string;

    private constructor(identity: Identity<number>, body: string)
    {
        super(identity);
        this.body = body;
    }

    public static reconstitute(id: number, body: string): InvoiceLineNote
    {
        return new InvoiceLineNote(Identity.of(id), body);
    }

    public getBody(): string
    {
        return this.body;
    }
}

class InvoiceLine extends Entity<number>
{
    private readonly label: string;
    private readonly notes: InvoiceLineNote[];

    private constructor(identity: Identity<number>, label: string, notes: InvoiceLineNote[])
    {
        super(identity);
        this.label = label;
        this.notes = notes;
    }

    public static reconstitute(id: number, label: string, notes: InvoiceLineNote[]): InvoiceLine
    {
        return new InvoiceLine(Identity.of(id), label, notes);
    }

    public getLabel(): string
    {
        return this.label;
    }

    public getNotes(): readonly InvoiceLineNote[]
    {
        return this.notes;
    }
}

class Invoice extends AggregateRoot<number>
{
    private readonly number: string;
    private readonly lines: InvoiceLine[];

    private constructor(identity: Identity<number>, number: string, lines: InvoiceLine[])
    {
        super(identity);
        this.number = number;
        this.lines = lines;
    }

    public static reconstitute(id: number, number: string, lines: InvoiceLine[]): Invoice
    {
        return new Invoice(Identity.of(id), number, lines);
    }

    public getNumber(): string
    {
        return this.number;
    }

    public getLines(): readonly InvoiceLine[]
    {
        return this.lines;
    }
}

class Customer extends AggregateRoot<number>
{
    private readonly name: string;

    private constructor(identity: Identity<number>, name: string)
    {
        super(identity);
        this.name = name;
    }

    public static create(name: string): Customer
    {
        return new Customer(Identity.pending(), name);
    }

    public static reconstitute(id: number, name: string): Customer
    {
        return new Customer(Identity.of(id), name);
    }

    public getName(): string
    {
        return this.name;
    }
}

/** A purchase records its customer by the customer's id, which `toRow()` reads. */
class Purchase extends AggregateRoot<number>
{
    private readonly customer: Customer;
    private readonly reference: string;

    private constructor(identity: Identity<number>, customer: Customer, reference: string)
    {
        super(identity);
        this.customer = customer;
        this.reference = reference;
    }

    public static create(customer: Customer, reference: string): Purchase
    {
        return new Purchase(Identity.pending(), customer, reference);
    }

    public getCustomer(): Customer
    {
        return this.customer;
    }

    public getReference(): string
    {
        return this.reference;
    }
}

/** A badge whose id the application assigns, as a uuid it may spell any way the server reads. */
class Badge extends AggregateRoot<string>
{
    private label: string;

    private constructor(identity: Identity<string>, label: string)
    {
        super(identity);
        this.label = label;
    }

    public static create(id: string, label: string): Badge
    {
        return new Badge(Identity.of(id), label);
    }

    public static reconstitute(id: string, label: string): Badge
    {
        return new Badge(Identity.of(id), label);
    }

    public getLabel(): string
    {
        return this.label;
    }

    public relabel(label: string): void
    {
        this.label = label;
    }
}

class DuplicateReferenceError extends Error
{
    public static readonly displayName: string = "DuplicateReferenceError";

    public constructor()
    {
        super("An order with this reference already exists.");
        this.name = "DuplicateReferenceError";
    }
}

type OrderParts = { readonly lines: OrderLine[] };

class OrderRepository extends AggregateRepository<typeof orders, Order, OrderParts>
{
    protected readonly table = orders;

    protected override readonly parts = parts(orders, {
        lines: ownsMany(orderLines, {
            via: orderLines.orderId,
            children: (order: Order) => order.getLines(),
            toDomain: (row) => OrderLine.reconstitute(row.id, row.sku, row.quantity),
            toRow: (line) => ({ sku: line.getSku(), quantity: line.getQuantity() }),
        }),
    });

    protected override readonly duplicates = [duplicateOf(orders.reference, (_order: Order) => new DuplicateReferenceError())];

    protected toDomain(row: InferRow<typeof orders>, orderParts: OrderParts): Order
    {
        return Order.reconstitute(row.id, row.reference, orderParts.lines);
    }

    protected toRow(order: Order): InferInsert<typeof orders>
    {
        return { reference: order.getReference() };
    }
}

type InvoiceLineParts = { readonly notes: InvoiceLineNote[] };
type InvoiceParts = { readonly lines: InvoiceLine[] };

class InvoiceRepository extends AggregateRepository<typeof invoices, Invoice, InvoiceParts>
{
    protected readonly table = invoices;

    protected override readonly parts = parts(invoices, {
        lines: ownsMany(invoiceLines, {
            via: invoiceLines.invoiceId,
            children: (invoice: Invoice) => invoice.getLines(),
            toDomain: (row, lineParts: InvoiceLineParts) => InvoiceLine.reconstitute(row.id, row.label, lineParts.notes),
            toRow: (line) => ({ label: line.getLabel() }),
            parts: {
                notes: ownsMany(invoiceLineNotes, {
                    via: invoiceLineNotes.lineId,
                    children: (line: InvoiceLine) => line.getNotes(),
                    toDomain: (row) => InvoiceLineNote.reconstitute(row.id, row.body),
                    toRow: (note) => ({ body: note.getBody() }),
                }),
            },
        }),
    });

    protected toDomain(row: InferRow<typeof invoices>, invoiceParts: InvoiceParts): Invoice
    {
        return Invoice.reconstitute(row.id, row.number, invoiceParts.lines);
    }

    protected toRow(invoice: Invoice): InferInsert<typeof invoices>
    {
        return { number: invoice.getNumber() };
    }
}

class CustomerRepository extends AggregateRepository<typeof customers, Customer>
{
    protected readonly table = customers;

    protected toDomain(row: InferRow<typeof customers>): Customer
    {
        return Customer.reconstitute(row.id, row.name);
    }

    protected toRow(customer: Customer): InferInsert<typeof customers>
    {
        return { name: customer.getName() };
    }
}

class PurchaseRepository extends AggregateRepository<typeof purchases, Purchase>
{
    protected readonly table = purchases;

    protected toDomain(_row: InferRow<typeof purchases>): Purchase
    {
        throw new Error("No purchase is read back in this file.");
    }

    protected toRow(purchase: Purchase): InferInsert<typeof purchases>
    {
        return { customerId: purchase.getCustomer().getId(), reference: purchase.getReference() };
    }
}

class BadgeRepository extends AggregateRepository<typeof badges, Badge>
{
    protected readonly table = badges;

    protected toDomain(row: InferRow<typeof badges>): Badge
    {
        return Badge.reconstitute(row.id, row.label);
    }

    protected toRow(badge: Badge): InferInsert<typeof badges>
    {
        return { id: badge.getId(), label: badge.getLabel() };
    }
}

/** The unique constraint `orders` declares over its reference, which the DDL creates under the same name. */
function declaredReferenceConstraintName(): string
{
    const [referenceConstraint] = orders.$definition.uniqueConstraints;

    if (referenceConstraint === undefined)
    {
        throw new Error("expected 'voltis_live_agg_orders' to declare a unique constraint over its reference, but it declares none");
    }

    return referenceConstraint.name;
}

/** A uuid as the server stores and returns it: lowercase, in its hyphenated groups. */
const STORED_UUID = "f0eebc99-9c0b-4ef8-bb6d-6bb9bd380a16";

const TABLE_NAMES = [
    "voltis_live_agg_orders",
    "voltis_live_agg_order_lines",
    "voltis_live_agg_invoices",
    "voltis_live_agg_invoice_lines",
    "voltis_live_agg_invoice_line_notes",
    "voltis_live_agg_customers",
    "voltis_live_agg_purchases",
    "voltis_live_agg_badges",
    "voltis_live_agg_duty",
] as const;

const boundUnitsOfWork: LiveUnitOfWork[] = [];
const rivalSessions: DriverConnection[] = [];

/** A unit of work under the case's own application name, released after the case. */
function bindUnitOfWork(applicationName: string, options: Partial<LiveManagerOptions> = {}): LiveUnitOfWork
{
    const unitOfWork = LiveUnitOfWork.bind(harness, { applicationName: applicationName, withEncryption: false, ...options });

    boundUnitsOfWork.push(unitOfWork);

    return unitOfWork;
}

/** Inserts an order through the admin connection, and hands back its id. */
async function storedOrderId(reference: string): Promise<number>
{
    const result = await harness.adminExecute("insert into voltis_live_agg_orders (reference) values ($1) returning id", [reference]);

    return Number(result.rows[0]?.["id"]);
}

/** Each stored order line's order and sku, by key. */
async function storedLines(): Promise<readonly { readonly orderId: number; readonly sku: string }[]>
{
    return (await harness.adminExecute("select order_id, sku from voltis_live_agg_order_lines order by id")).rows.map((row) => ({
        orderId: Number(row["order_id"]),
        sku: String(row["sku"]),
    }));
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw(`
        create table voltis_live_agg_orders (
            id bigint generated always as identity primary key,
            reference text not null,
            constraint ${declaredReferenceConstraintName()} unique (reference)
        );
        create table voltis_live_agg_order_lines (
            id bigint generated always as identity primary key,
            order_id bigint not null references voltis_live_agg_orders (id),
            sku text not null,
            quantity integer not null
        );
        create table voltis_live_agg_invoices (id bigint generated always as identity primary key, number text not null);
        create table voltis_live_agg_invoice_lines (
            id bigint generated always as identity primary key,
            invoice_id bigint not null references voltis_live_agg_invoices (id),
            label text not null,
            deleted_at timestamptz(3)
        );
        create table voltis_live_agg_invoice_line_notes (
            id bigint generated always as identity primary key,
            line_id bigint not null references voltis_live_agg_invoice_lines (id),
            body text not null
        );
        create table voltis_live_agg_customers (id bigint generated always as identity primary key, name text not null);
        create table voltis_live_agg_purchases (
            id bigint generated always as identity primary key,
            customer_id bigint not null references voltis_live_agg_customers (id),
            reference text not null
        );
        create table voltis_live_agg_badges (id uuid primary key, label text not null);
        create table voltis_live_agg_duty (id integer primary key, on_duty boolean not null);
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw(`truncate ${TABLE_NAMES.join(", ")} restart identity`);
});

afterEach(async () => {
    for (const rival of rivalSessions.splice(0))
    {
        await rival.close();
    }

    for (const unitOfWork of boundUnitsOfWork.splice(0))
    {
        await unitOfWork.release();
    }
});

afterAll(async () => {
    await harness.stop();
});

describe("loading an aggregate", () => {
    liveTest("a root is read on the write side even with a read side configured, since it is loaded to be changed", async () => {
        const writeSideName = "voltis-live-agg-write-side";
        const readSideName = "voltis-live-agg-write-side-read";
        const unitOfWork = bindUnitOfWork(writeSideName, { connectionOverrides: { read: { applicationName: readSideName } } });
        const orderId = await storedOrderId("ORD-READ");

        await unitOfWork.inRequest(async () => await new OrderRepository().findOrFail(orderId));

        // Presence checks after use: a backend is idle in its pool until release.
        expect([await backendCount(harness, writeSideName), await backendCount(harness, readSideName)]).toEqual([1, 0]);
    });

    liveTest("parts load in key order over rows the server hands back out of key order", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-agg-part-order");
        const orderId = await storedOrderId("ORD-ORDERED");

        await harness.adminExecute(
            "insert into voltis_live_agg_order_lines (id, order_id, sku, quantity) overriding system value "
            + "values (3, $1, 'third', 1), (1, $1, 'first', 1), (2, $1, 'second', 1)",
            [orderId]
        );

        // Read with no ordering, the server hands the rows back as it stored them.
        expect((await harness.adminExecute("select id from voltis_live_agg_order_lines")).rows).toEqual([{ id: "3" }, { id: "1" }, { id: "2" }]);

        const skus = await unitOfWork.inRequest(async () =>
            (await new OrderRepository().findOrFail(orderId)).getLines().map((line) => line.getSku())
        );

        expect(skus).toEqual(["first", "second", "third"]);
    });
});

describe("writing an aggregate under real foreign keys", () => {
    liveTest("a new root's parts are inserted after it, holding the key its INSERT returned, and removing the root deletes them first", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-agg-write-order");
        const repository = new OrderRepository();

        const orderId = await unitOfWork.inRequest(async () =>
        {
            const order = Order.create("ORD-NEW");

            order.addLine(OrderLine.create("first", 1));
            order.addLine(OrderLine.create("second", 2));
            repository.stage(order);
            await unitOfWork.engine.commit();

            return order.getId();
        });

        expect(await storedLines()).toEqual([{ orderId: orderId, sku: "first" }, { orderId: orderId, sku: "second" }]);

        await unitOfWork.inRequest(async () =>
        {
            repository.remove(await repository.findOrFail(orderId));
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute(
            "select (select count(*) from voltis_live_agg_orders) + (select count(*) from voltis_live_agg_order_lines) as remaining"
        )).rows).toEqual([{ remaining: "0" }]);
    });

    liveTest("a duplicate reference is translated by the constraint name the server reports, as the repository's own error", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-agg-duplicate");
        const repository = new OrderRepository();

        await storedOrderId("ORD-TAKEN");

        const refusal = await unitOfWork.inRequest(async () =>
        {
            repository.stage(Order.create("ORD-TAKEN"));

            return await FailureCapture.rejection(async () => await unitOfWork.engine.commit(), DuplicateReferenceError);
        });

        expect(refusal.cause).toBeInstanceOf(UniqueViolationError);
        expect((refusal.cause as UniqueViolationError).constraintName).toBe(declaredReferenceConstraintName());
    });

    liveTest("a real serialisation failure retried: the rollback takes the root's key back, so the second attempt inserts it anew and its parts hold that attempt's key", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-agg-retry");
        const repository = new OrderRepository();
        const rival = await harness.openConnection({ applicationName: "voltis-live-agg-retry-rival" });
        const keysAfterEachFlush: number[] = [];

        rivalSessions.push(rival);

        await harness.adminExecuteRaw("insert into voltis_live_agg_duty (id, on_duty) values (1, true), (2, true)");
        // A write skew: the rival reads row 2 and writes row 1, the
        // transaction below the reverse, so one of the two must fail.
        await rival.execute({ text: "begin isolation level serializable", parameters: [] });
        await rival.execute({ text: "select on_duty from voltis_live_agg_duty where id = 2", parameters: [] });
        await rival.execute({ text: "update voltis_live_agg_duty set on_duty = false where id = 1", parameters: [] });

        const finalKey = await unitOfWork.inRequest(async () =>
        {
            const order = Order.create("ORD-RETRIED");

            order.addLine(OrderLine.create("first", 1));
            order.addLine(OrderLine.create("second", 2));

            await unitOfWork.engine.transactional(async () =>
            {
                repository.stage(order);
                await unitOfWork.engine.commit();
                keysAfterEachFlush.push(order.getId());

                await db().select("select on_duty from voltis_live_agg_duty where id = 1");
                await db().update("update voltis_live_agg_duty set on_duty = false where id = 2");

                if (keysAfterEachFlush.length === 1)
                {
                    await rival.execute({ text: "commit", parameters: [] });
                }
            }, { isolation: "serializable", retries: 1 });

            return order.getId();
        });

        const [firstAttemptKey, secondAttemptKey] = keysAfterEachFlush;

        expect(keysAfterEachFlush).toHaveLength(2);
        expect(secondAttemptKey).not.toBe(firstAttemptKey);
        expect(finalKey).toBe(secondAttemptKey as number);
        expect((await harness.adminExecute("select id from voltis_live_agg_orders")).rows).toEqual([{ id: String(secondAttemptKey) }]);
        expect(await storedLines()).toEqual([
            { orderId: secondAttemptKey as number, sku: "first" },
            { orderId: secondAttemptKey as number, sku: "second" },
        ]);
    }, 15_000);

    liveTest("a root referencing another new root's id, through a commit() between them inside transactional(): the real foreign key holds, and both stand once the transaction commits", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-agg-reference");
        const customerRepository = new CustomerRepository();
        const purchaseRepository = new PurchaseRepository();

        const customerId = await unitOfWork.inRequest(async () => await unitOfWork.engine.transactional(async () =>
        {
            const customer = Customer.create("Ann");

            customerRepository.stage(customer);
            await unitOfWork.engine.commit();

            purchaseRepository.stage(Purchase.create(customer, "P-1"));
            await unitOfWork.engine.commit();

            // Both rows are written, but no other session sees either
            // before the transaction's COMMIT.
            expect((await harness.adminExecute("select count(*) as stored from voltis_live_agg_purchases")).rows).toEqual([{ stored: "0" }]);

            return customer.getId();
        }));

        expect((await harness.adminExecute("select customer_id, reference from voltis_live_agg_purchases")).rows).toEqual([
            { customer_id: String(customerId), reference: "P-1" },
        ]);
    });
});

describe("a part table with soft deletes", () => {
    liveTest("the server filters its retired rows from the load, and removing the root deletes them with their own parts, so the real foreign keys hold", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-agg-soft-parts");
        const repository = new InvoiceRepository();
        const invoiceId = Number((await harness.adminExecute(
            "insert into voltis_live_agg_invoices (number) values ('INV-1') returning id"
        )).rows[0]?.["id"]);

        await harness.adminExecute(
            "insert into voltis_live_agg_invoice_lines (invoice_id, label, deleted_at) values ($1, 'live', null), ($1, 'retired', now())",
            [invoiceId]
        );
        await harness.adminExecuteRaw(
            "insert into voltis_live_agg_invoice_line_notes (line_id, body) "
            + "select id, 'a note on the retired line' from voltis_live_agg_invoice_lines where label = 'retired'"
        );

        await unitOfWork.inRequest(async () =>
        {
            const invoice = await repository.findOrFail(invoiceId);

            expect(invoice.getLines().map((line) => line.getLabel())).toEqual(["live"]);

            repository.remove(invoice);
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute(
            "select (select count(*) from voltis_live_agg_invoices) + (select count(*) from voltis_live_agg_invoice_lines) "
            + "+ (select count(*) from voltis_live_agg_invoice_line_notes) as remaining"
        )).rows).toEqual([{ remaining: "0" }]);
    });
});

describe("an id spelled another way the server reads", () => {
    liveTest("an entity created with an uppercase uuid is stored, keeps its own spelling, is tracked under the stored form, and an edit commits as an UPDATE of its row", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-agg-id-spelling");
        const repository = new BadgeRepository();

        await unitOfWork.inRequest(async () =>
        {
            const badge = Badge.create(STORED_UUID.toUpperCase(), "first");

            repository.stage(badge);
            await unitOfWork.engine.commit();

            expect(badge.getId()).toBe(STORED_UUID.toUpperCase());
            expect(await repository.find(STORED_UUID)).toBe(badge);

            badge.relabel("second");
            repository.stage(badge);
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select id::text as id, label from voltis_live_agg_badges")).rows).toEqual([
            { id: STORED_UUID, label: "second" },
        ]);
    });
});
