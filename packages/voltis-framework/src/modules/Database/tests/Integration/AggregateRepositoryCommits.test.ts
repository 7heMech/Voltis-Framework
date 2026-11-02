import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { RepositoryDefinitionError } from "@voltis/modules/Database/Errors/RepositoryDefinitionError";
import { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
import { UniqueViolationError } from "@voltis/modules/Database/Errors/UniqueViolationError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { duplicateOf } from "@voltis/modules/Database/Orm/Helpers/duplicateOf";
import { ownsMany } from "@voltis/modules/Database/Orm/Helpers/ownsMany";
import { ownsOne } from "@voltis/modules/Database/Orm/Helpers/ownsOne";
import { parts } from "@voltis/modules/Database/Orm/Helpers/parts";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Entity } from "@voltis/modules/Domain/Entity";
import { Identity } from "@voltis/modules/Domain/Identity";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { FakeOrmDatabaseOptions } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * How an aggregate repository loads an aggregate with the parts it
 * owns and writes it back by membership: every new entity takes the
 * key its INSERT returned, and a part of a new owner its owner's key in
 * its via column; parts load one query per level and belong to one
 * owner; a removal deletes parts before their owner; a rollback undoes
 * what the commit changed in memory; a duplicate key becomes the
 * repository's own error; and the request-end report counts a changed
 * membership as a change.
 */

const orders = table("orders", { id: idPrimaryKey(), reference: text().unique() });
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
const invoices = table("invoices", { id: idPrimaryKey(), number: text() });
const invoiceLines = table("invoice_lines", {
    id: idPrimaryKey(),
    invoiceId: foreignId((): ReferencedColumn => invoices.id),
    label: text(),
    ...softDeletes(),
}, { softDeletes: "deletedAt" });
const invoiceLineNotes = table("invoice_line_notes", {
    id: idPrimaryKey(),
    lineId: foreignId((): ReferencedColumn => invoiceLines.id),
    body: text(),
});
const products = table("products", { id: uuid().primaryKey(), sku: text().unique() });
const tags = table("tags", { id: uuid().primaryKey(), label: text() });
const tickets = table("tickets", { id: serial().primaryKey(), subject: text() });

class Adjustment extends Entity<number>
{
    private amount: number;

    private constructor(identity: Identity<number>, amount: number)
    {
        super(identity);
        this.amount = amount;
    }

    public static create(amount: number): Adjustment
    {
        return new Adjustment(Identity.pending(), amount);
    }

    public static reconstitute(id: number, amount: number): Adjustment
    {
        return new Adjustment(Identity.of(id), amount);
    }

    public getAmount(): number
    {
        return this.amount;
    }

    public setAmount(amount: number): void
    {
        this.amount = amount;
    }
}

class OrderLine extends Entity<number>
{
    private readonly sku: string;
    private quantity: number;
    private readonly adjustments: Adjustment[];

    private constructor(identity: Identity<number>, sku: string, quantity: number, adjustments: Adjustment[])
    {
        super(identity);
        this.sku = sku;
        this.quantity = quantity;
        this.adjustments = adjustments;
    }

    public static create(sku: string, quantity: number): OrderLine
    {
        return new OrderLine(Identity.pending(), sku, quantity, []);
    }

    public static reconstitute(id: number, sku: string, quantity: number, adjustments: Adjustment[]): OrderLine
    {
        return new OrderLine(Identity.of(id), sku, quantity, adjustments);
    }

    public getSku(): string
    {
        return this.sku;
    }

    public getQuantity(): number
    {
        return this.quantity;
    }

    public setQuantity(quantity: number): void
    {
        this.quantity = quantity;
    }

    public getAdjustments(): readonly Adjustment[]
    {
        return this.adjustments;
    }

    public addAdjustment(adjustment: Adjustment): void
    {
        this.adjustments.push(adjustment);
    }
}

class ShippingAddress extends Entity<number>
{
    private readonly city: string;

    private constructor(identity: Identity<number>, city: string)
    {
        super(identity);
        this.city = city;
    }

    public static create(city: string): ShippingAddress
    {
        return new ShippingAddress(Identity.pending(), city);
    }

    public static reconstitute(id: number, city: string): ShippingAddress
    {
        return new ShippingAddress(Identity.of(id), city);
    }

    public getCity(): string
    {
        return this.city;
    }
}

class Order extends AggregateRoot<number>
{
    private readonly reference: string;
    private readonly lines: OrderLine[];
    private address: ShippingAddress | null;

    private constructor(identity: Identity<number>, reference: string, lines: OrderLine[], address: ShippingAddress | null)
    {
        super(identity);
        this.reference = reference;
        this.lines = lines;
        this.address = address;
    }

    public static create(reference: string): Order
    {
        return new Order(Identity.pending(), reference, [], null);
    }

    public static reconstitute(id: number, reference: string, lines: OrderLine[], address: ShippingAddress | null): Order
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

    public addLine(line: OrderLine): void
    {
        this.lines.push(line);
    }

    public removeLine(line: OrderLine): void
    {
        this.lines.splice(this.lines.indexOf(line), 1);
    }

    public moveLineToEnd(line: OrderLine): void
    {
        this.removeLine(line);
        this.lines.push(line);
    }

    public getAddress(): ShippingAddress | null
    {
        return this.address;
    }

    public setAddress(address: ShippingAddress | null): void
    {
        this.address = address;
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

class Product extends AggregateRoot<string>
{
    private readonly sku: string;

    private constructor(identity: Identity<string>, sku: string)
    {
        super(identity);
        this.sku = sku;
    }

    public static create(sku: string): Product
    {
        return new Product(Identity.uuid(), sku);
    }

    public static reconstitute(id: string, sku: string): Product
    {
        return new Product(Identity.of(id), sku);
    }

    public getSku(): string
    {
        return this.sku;
    }
}

class Tag extends AggregateRoot<string>
{
    private readonly label: string;

    private constructor(identity: Identity<string>, label: string)
    {
        super(identity);
        this.label = label;
    }

    public static create(label: string): Tag
    {
        return new Tag(Identity.uuid(), label);
    }

    public static reconstitute(id: string, label: string): Tag
    {
        return new Tag(Identity.of(id), label);
    }

    public getLabel(): string
    {
        return this.label;
    }
}

class Ticket extends AggregateRoot<number>
{
    private readonly subject: string;

    private constructor(identity: Identity<number>, subject: string)
    {
        super(identity);
        this.subject = subject;
    }

    public static create(subject: string): Ticket
    {
        return new Ticket(Identity.pending(), subject);
    }

    public static reconstitute(id: number, subject: string): Ticket
    {
        return new Ticket(Identity.of(id), subject);
    }

    public getSubject(): string
    {
        return this.subject;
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

class DuplicateSkuError extends Error
{
    public static readonly displayName: string = "DuplicateSkuError";

    public constructor()
    {
        super("A product with this SKU already exists.");
        this.name = "DuplicateSkuError";
    }
}

type OrderParts = { readonly lines: OrderLine[]; readonly address: ShippingAddress | null };

class OrderRepository extends AggregateRepository<typeof orders, Order, OrderParts>
{
    protected readonly table = orders;

    protected override readonly parts = parts(orders, {
        lines: ownsMany(orderLines, {
            via: orderLines.orderId,
            children: (order: Order) => order.getLines(),
            toDomain: (row, lineParts) => OrderLine.reconstitute(row.id, row.sku, row.quantity, lineParts.adjustments),
            toRow: (line) => ({ sku: line.getSku(), quantity: line.getQuantity() }),
            parts: {
                adjustments: ownsMany(lineAdjustments, {
                    via: lineAdjustments.lineId,
                    children: (line: OrderLine) => line.getAdjustments(),
                    toDomain: (row) => Adjustment.reconstitute(row.id, row.amount),
                    toRow: (adjustment) => ({ amount: adjustment.getAmount() }),
                }),
            },
        }),
        address: ownsOne(shippingAddresses, {
            via: shippingAddresses.orderId,
            children: (order: Order) => order.getAddress(),
            toDomain: (row) => ShippingAddress.reconstitute(row.id, row.city),
            toRow: (address) => ({ city: address.getCity() }),
        }),
    });

    protected override readonly duplicates = [duplicateOf(orders.reference, (_order: Order) => new DuplicateReferenceError())];

    protected toDomain(row: InferRow<typeof orders>, orderParts: OrderParts): Order
    {
        return Order.reconstitute(row.id, row.reference, orderParts.lines, orderParts.address);
    }

    protected toRow(order: Order): InferInsert<typeof orders>
    {
        return { reference: order.getReference() };
    }
}

/**
 * Order lines whose mapping hands back a via cell of its own, the owner
 * key the repository is told to claim, through a record the compiler
 * does not check for extra cells.
 */
class OwnerClaimingOrderRepository extends OrderRepository
{
    public claimedOrderId: number = 999;

    protected override readonly parts = parts(orders, {
        lines: ownsMany(orderLines, {
            via: orderLines.orderId,
            children: (order: Order) => order.getLines(),
            toDomain: (row, lineParts) => OrderLine.reconstitute(row.id, row.sku, row.quantity, lineParts.adjustments),
            toRow: (line) =>
            {
                const lineRecord = { orderId: this.claimedOrderId, sku: line.getSku(), quantity: line.getQuantity() };

                return lineRecord;
            },
            parts: {
                adjustments: ownsMany(lineAdjustments, {
                    via: lineAdjustments.lineId,
                    children: (line: OrderLine) => line.getAdjustments(),
                    toDomain: (row) => Adjustment.reconstitute(row.id, row.amount),
                    toRow: (adjustment) => ({ amount: adjustment.getAmount() }),
                }),
            },
        }),
        address: ownsOne(shippingAddresses, {
            via: shippingAddresses.orderId,
            children: (order: Order) => order.getAddress(),
            toDomain: (row) => ShippingAddress.reconstitute(row.id, row.city),
            toRow: (address) => ({ city: address.getCity() }),
        }),
    });
}

type InvoiceParts = { readonly lines: InvoiceLine[] };

/** An invoice whose lines are retired rather than deleted, each with notes of its own. */
class InvoiceRepository extends AggregateRepository<typeof invoices, Invoice, InvoiceParts>
{
    protected readonly table = invoices;

    protected override readonly parts = parts(invoices, {
        lines: ownsMany(invoiceLines, {
            via: invoiceLines.invoiceId,
            children: (invoice: Invoice) => invoice.getLines(),
            toDomain: (row, lineParts) => InvoiceLine.reconstitute(row.id, row.label, lineParts.notes),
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

class ProductRepository extends AggregateRepository<typeof products, Product>
{
    protected readonly table = products;
    protected override readonly duplicates = [duplicateOf(products.sku, (_product: Product) => new DuplicateSkuError())];

    protected toDomain(row: InferRow<typeof products>): Product
    {
        return Product.reconstitute(row.id, row.sku);
    }

    protected toRow(product: Product): InferInsert<typeof products>
    {
        return { id: product.getId(), sku: product.getSku() };
    }
}

class TagRepository extends AggregateRepository<typeof tags, Tag>
{
    protected readonly table = tags;

    protected toDomain(row: InferRow<typeof tags>): Tag
    {
        return Tag.reconstitute(row.id, row.label);
    }

    protected toRow(tag: Tag): InferInsert<typeof tags>
    {
        return { id: tag.getId(), label: tag.getLabel() };
    }
}

class TicketRepository extends AggregateRepository<typeof tickets, Ticket>
{
    protected readonly table = tickets;

    protected toDomain(row: InferRow<typeof tickets>): Ticket
    {
        return Ticket.reconstitute(row.id, row.subject);
    }

    protected toRow(ticket: Ticket): InferInsert<typeof tickets>
    {
        return { subject: ticket.getSubject() };
    }
}

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

/**
 * The fake for one case, holding two stored orders: order 1 owns lines
 * 11 and 12 — line 11 owning adjustment 111 — and shipping address
 * 1001; order 2 owns line 21 and no address.
 */
function bindStoredOrders(options: FakeOrmDatabaseOptions = {}): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind(options)
        .hold("orders", [{ id: 1, reference: "R-1" }, { id: 2, reference: "R-2" }])
        .hold("order_lines", [
            { id: 11, order_id: 1, sku: "a", quantity: 2 },
            { id: 12, order_id: 1, sku: "b", quantity: 1 },
            { id: 21, order_id: 2, sku: "c", quantity: 1 },
        ])
        .hold("line_adjustments", [{ id: 111, line_id: 11, amount: -5 }])
        .hold("shipping_addresses", [{ id: 1001, order_id: 1, city: "Leeds" }]);

    boundDatabases.push(database);

    return database;
}

/** A capturing logger for a case that reads the request-end report, installed before the fake binds. */
function captureLogs(): CapturingTransport
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    return transport;
}

/** The table each DELETE named, in the order they were sent. */
function deletedTables(database: FakeOrmDatabase): readonly (string | undefined)[]
{
    return database.writeStatements()
        .filter((statementText) => statementText.startsWith("delete "))
        .map((statementText) => /^delete from "([^"]+)"/.exec(statementText)?.[1]);
}

async function failureOf(work: Promise<unknown>): Promise<unknown>
{
    return await work.then(() => null, (failure: unknown) => failure);
}

/** Runs `work` in a request scope that then ends as completed, so the request-end report runs. */
async function inCompletedScope(work: () => Promise<void>): Promise<void>
{
    const store = new RequestScopedInstanceStore();

    await runInTestRequestScope(work, { store: store });
    store.dispose({ outcome: "completed" });
    await log().flush();
}

function uniqueViolation(constraintName: string): UniqueViolationError
{
    return new UniqueViolationError(`duplicate key value violates unique constraint "${constraintName}"`, {
        sqlState: "23505",
        sql: "insert into …",
        parameterCount: 2,
        constraintName: constraintName,
    });
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }

    for (const restoreLogger of loggerRestorers.splice(0))
    {
        restoreLogger();
    }
});

describe("writing a new aggregate", () => {
    test("its parts are inserted after their owner, each via cell holding the key its owner's INSERT returned, and recommitting it sends nothing", async () => {
        const database = bindStoredOrders();
        const repository = new OrderRepository();

        const assignedIds = await runInTestRequestScope(async () =>
        {
            const order = Order.create("R-3");
            const firstLine = OrderLine.create("d", 2);
            const secondLine = OrderLine.create("e", 1);
            const adjustment = Adjustment.create(-5);

            firstLine.addAdjustment(adjustment);
            order.addLine(firstLine);
            order.addLine(secondLine);
            repository.stage(order);
            await database.engine.commit();

            // The inserted owner records the parts it was inserted with, so
            // committing it unchanged finds them its own and writes nothing.
            repository.stage(order);
            await database.engine.commit();

            return [order.getId(), firstLine.getId(), secondLine.getId(), adjustment.getId()];
        });

        const [orderRow, firstLineRow, secondLineRow, adjustmentRow] = database.insertedRowsSoFar();

        // No key is known before the owner's INSERT returns one, so each
        // level's INSERT is built only once its owner's has run.
        expect(database.insertedRowsSoFar().map((inserted) => inserted.tableName)).toEqual(["orders", "order_lines", "order_lines", "line_adjustments"]);
        expect([firstLineRow?.cells.get("order_id"), secondLineRow?.cells.get("order_id")]).toEqual([orderRow?.key, orderRow?.key]);
        expect(adjustmentRow?.cells.get("line_id")).toBe(firstLineRow?.key as number);
        expect<readonly unknown[]>(assignedIds).toEqual([
            orderRow?.key, firstLineRow?.key, secondLineRow?.key, adjustmentRow?.key,
        ]);
        expect(database.writeStatements()).toHaveLength(4);
    });

    test("its parts' INSERTs are built on each attempt from the key that attempt's owner INSERT returned, so a retried commit fills the via cell with the key that stood", async () => {
        const database = bindStoredOrders({ transactions: { defaultRetries: 1 } });
        const repository = new OrderRepository();

        database.failNextStatementContaining('insert into "order_lines"', new SerializationFailureError(
            "could not serialize access",
            { sqlState: "40001", sql: "insert into …", parameterCount: 3 }
        ));

        const assignedIds = await runInTestRequestScope(async () =>
        {
            const order = Order.create("R-3");
            const line = OrderLine.create("d", 2);

            order.addLine(line);
            repository.stage(order);
            await database.engine.commit();

            return [order.getId(), line.getId()];
        });

        const lineInserts = database.statements().filter((statement) => statement.text.startsWith('insert into "order_lines"'));
        const sentOwnerKeys = lineInserts.map((statement) =>
        {
            const sentColumns = /^insert into "order_lines" \(([^)]*)\)/.exec(statement.text)?.[1]?.split(", ") ?? [];

            return statement.parameters[sentColumns.indexOf('"order_id"')];
        });

        // The first attempt's owner INSERT returned 101 before its part's
        // INSERT failed; the attempt that stood returned 102.
        expect(sentOwnerKeys).toEqual([101, 102]);
        expect(assignedIds).toEqual([102, 103]);
    });

    test("a commit rolled back with its transaction returns every id it assigned to pending", async () => {
        const database = bindStoredOrders();
        const repository = new OrderRepository();

        const outcome = await runInTestRequestScope(async () =>
        {
            const order = Order.create("R-3");
            const line = OrderLine.create("d", 1);

            order.addLine(line);

            const failure = await failureOf(database.engine.transactional(async () =>
            {
                repository.stage(order);
                await database.engine.commit();

                expect([order.hasId(), line.hasId()]).toEqual([true, true]);

                throw new Error("the use case failed after its commit");
            }));

            return { failure: failure, idsAfterRollback: [order.hasId(), line.hasId()] };
        });

        // The rows went with the transaction, so a key left on the objects
        // would point at nothing and their next commit would skip them.
        expect((outcome.failure as Error).message).toBe("the use case failed after its commit");
        expect(outcome.idsAfterRollback).toEqual([false, false]);
    });
});

describe("a new aggregate over a serial() key", () => {
    // Regression: a serial() column carries no declared default, its
    // sequence is the default, and the pending-id check once read the
    // declared default alone, refusing the commit before any SQL.
    test("takes the key its sequence fills, since the database fills it", async () => {
        const database = FakeOrmDatabase.bind();
        const repository = new TicketRepository();

        boundDatabases.push(database);

        const assignedId = await runInTestRequestScope(async () =>
        {
            const ticket = Ticket.create("printer jam");

            repository.stage(ticket);
            await database.engine.commit();

            return ticket.getId();
        });

        const [ticketRow] = database.insertedRowsSoFar();

        expect(database.writeStatements()).toEqual(['insert into "tickets" ("subject") values ($1) returning "tickets"."id" as "c0", "tickets"."subject" as "c1"']);
        expect(assignedId).toBe(ticketRow?.key as number);
    });
});

describe("loading an aggregate", () => {
    test("a batch of roots loads each part level in one query, ordered by key, hands each owner its own parts and tracks every part", async () => {
        const database = bindStoredOrders();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const [firstOrder, secondOrder] = await repository.query().where(orders.id.in([1, 2])).orderBy(orders.id.asc()).get();
            const loadedParts = [
                ...(firstOrder?.getLines() ?? []),
                ...(firstOrder?.getLines()[0]?.getAdjustments() ?? []),
                firstOrder?.getAddress(),
                ...(secondOrder?.getLines() ?? []),
            ];

            expect(firstOrder?.getLines().map((line) => [line.getSku(), line.getAdjustments().map((adjustment) => adjustment.getAmount())])).toEqual([["a", [-5]], ["b", []]]);
            expect(firstOrder?.getAddress()?.getCity()).toBe("Leeds");
            expect(secondOrder?.getLines().map((line) => line.getSku())).toEqual(["c"]);
            expect(secondOrder?.getAddress()).toBeNull();
            expect(loadedParts.map((part) => part !== undefined && part !== null && database.engine.isTracked(part))).toEqual([true, true, true, true, true]);
        });

        const selects = database.statements().map((statement) => statement.text).filter((statementText) => statementText.startsWith("select "));

        expect(selects.map((statementText) => /^select "([^"]+)"\./.exec(statementText)?.[1])).toEqual(["orders", "order_lines", "line_adjustments", "shipping_addresses"]);
        // The fake orders nothing, so the ordering is pinned by the text.
        expect(selects[1]).toContain('order by "order_lines"."id" asc');
    });

    test("an aggregate reads the write side, and a read pinned to the read side takes its parts there too", async () => {
        const database = bindStoredOrders({ withReadReplica: true });
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            await repository.findOrFail(1);

            const unpinnedSides = database.statements().map((statement) => statement.side);

            await repository.read.findOrFail(2);

            const pinnedSides = database.statements().slice(unpinnedSides.length).map((statement) => statement.side);

            // A lagging replica could let a business rule pass on data the
            // primary has already overtaken, so only an explicit pin reads it.
            expect(unpinnedSides).toEqual([ConnectionSide.Write, ConnectionSide.Write, ConnectionSide.Write, ConnectionSide.Write]);
            expect([...new Set(pinnedSides)]).toEqual([ConnectionSide.Read]);
        });
    });

    test("outside any request scope a root loads whole, each part level in one query, and nothing is tracked, so each read builds its objects afresh", async () => {
        const database = bindStoredOrders();
        const repository = new OrderRepository();
        const partsOf = (order: Order): readonly object[] => [
            ...order.getLines(),
            ...(order.getLines()[0]?.getAdjustments() ?? []),
            order.getAddress() as ShippingAddress,
        ];

        const firstRead = await repository.findOrFail(1);
        const secondRead = await repository.findOrFail(1);

        expect(firstRead.getLines().map((line) => [line.getSku(), line.getAdjustments().map((adjustment) => adjustment.getAmount())])).toEqual([["a", [-5]], ["b", []]]);
        expect(firstRead.getAddress()?.getCity()).toBe("Leeds");
        expect([firstRead, ...partsOf(firstRead)].map((loaded) => database.engine.isTracked(loaded))).toEqual([false, false, false, false, false]);
        expect(secondRead).not.toBe(firstRead);
        expect(partsOf(secondRead).filter((part) => partsOf(firstRead).includes(part))).toEqual([]);
        expect(database.statements().map((statement) => /^select "([^"]+)"\./.exec(statement.text)?.[1])).toEqual([
            "orders", "order_lines", "line_adjustments", "shipping_addresses",
            "orders", "order_lines", "line_adjustments", "shipping_addresses",
        ]);
    });

    test("a second read of a root the request holds hands it back as held, parts and all, so an edit made to a part since survives the read", async () => {
        bindStoredOrders();

        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(1);
            const [firstLine] = order.getLines() as [OrderLine];

            firstLine.setQuantity(9);

            const [readAgain] = await repository.query().where(orders.id.eq(1)).get();

            expect(readAgain).toBe(order);
            expect(readAgain?.getLines()[0]).toBe(firstLine);
            expect(firstLine.getQuantity()).toBe(9);
        });
    });

    test("an ownsOne() part with several rows for one owner is refused at the read", async () => {
        bindStoredOrders().hold("shipping_addresses", [{ id: 1002, order_id: 1, city: "York" }]);

        const repository = new OrderRepository();
        const failure = await runInTestRequestScope(async () => await failureOf(repository.find(1)));

        expect(failure).toBeInstanceOf(RepositoryDefinitionError);
        expect((failure as Error).message).toContain("is declared with ownsOne(), but one owner has 2 rows");
    });
});

describe("writing a loaded aggregate by membership", () => {
    test("a part added to a loaded owner is inserted under the owner's key, and the next commit sends nothing", async () => {
        const database = bindStoredOrders();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(1);
            const addedLine = OrderLine.create("added", 3);

            order.addLine(addedLine);
            repository.stage(order);
            await database.engine.commit();

            expect(database.insertedRowsSoFar().map((inserted) => [inserted.tableName, inserted.cells.get("order_id")])).toEqual([["order_lines", 1]]);
            expect(addedLine.getId()).toBe(database.insertedRowsSoFar()[0]?.key as number);

            // Regression: the inserted part's snapshot kept the via cell its
            // INSERT was sent, which its write shape never holds, so the next
            // commit read the via column as emptied and refused to plan it.
            const writesBefore = database.writeStatements().length;

            repository.stage(order);
            await database.engine.commit();

            expect(database.writeStatements()).toHaveLength(writesBefore);
        });
    });

    test("changed parts are updated by their own keys, a replaced ownsOne() part is deleted for its successor, and the next commit sends nothing", async () => {
        const database = bindStoredOrders();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(1);
            const [firstLine] = order.getLines() as [OrderLine];
            const [adjustment] = firstLine.getAdjustments() as [Adjustment];
            const storedAddress = order.getAddress() as ShippingAddress;

            firstLine.setQuantity(9);
            adjustment.setAmount(-6);
            order.setAddress(ShippingAddress.create("York"));
            repository.stage(order);
            await database.engine.commit();

            const updates = database.statements().filter((statement) => statement.text.startsWith("update "));

            expect(database.insertedRowsSoFar().map((inserted) => [inserted.tableName, inserted.cells.get("order_id")])).toEqual([["shipping_addresses", 1]]);
            expect(updates.map((update) => [/^update "([^"]+)"/.exec(update.text)?.[1], update.parameters])).toEqual([
                ["order_lines", [9, 11]],
                ["line_adjustments", [-6, 111]],
            ]);
            expect(deletedTables(database)).toEqual(["shipping_addresses"]);
            expect(database.engine.isTracked(storedAddress)).toBe(false);

            // One part swapped for another keeps the count the same, so only
            // comparing the parts themselves sees the owner's parts change.
            const writesBefore = database.writeStatements().length;

            repository.stage(order);
            await database.engine.commit();

            expect(database.writeStatements()).toHaveLength(writesBefore);
        });
    });

    test("parts reordered in their owner are the same parts: the commit writes nothing and refuses nothing, and the request-end report counts no change", async () => {
        // Membership is by identity: a part is the same part wherever its
        // owner holds it, so only a part added or removed changes what the
        // owner owns.
        const transport = captureLogs();
        const database = bindStoredOrders();
        const repository = new OrderRepository();

        await inCompletedScope(async () =>
        {
            const order = await repository.findOrFail(1);

            order.moveLineToEnd(order.getLines()[0] as OrderLine);

            expect(order.getLines().map((line) => line.getId())).toEqual([12, 11]);

            repository.stage(order);
            await database.engine.commit();
        });

        await inCompletedScope(async () =>
        {
            const order = await repository.findOrFail(1);

            order.moveLineToEnd(order.getLines()[0] as OrderLine);
        });

        expect(database.writeStatements()).toEqual([]);
        expect(transport.records().filter((record) => "changedObjectCount" in record.context)).toEqual([]);
    });

    test("a part equal in every value to the one it replaces is a new part: the stored row is deleted, and the new one inserted under the owner's key", async () => {
        const database = bindStoredOrders();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(1);
            const storedLine = order.getLines()[1] as OrderLine;
            const equalLine = OrderLine.create(storedLine.getSku(), storedLine.getQuantity());

            order.removeLine(storedLine);
            order.addLine(equalLine);
            repository.stage(order);
            await database.engine.commit();

            expect([database.engine.isTracked(storedLine), database.engine.isTracked(equalLine)]).toEqual([false, true]);
            expect(equalLine.getId()).toBe(database.insertedRowsSoFar()[0]?.key as number);
        });

        expect(database.insertedRowsSoFar().map((inserted) => [inserted.tableName, inserted.cells.get("order_id"), inserted.cells.get("sku")])).toEqual([
            ["order_lines", 1, "b"],
        ]);
        expect(deletedTables(database)).toEqual(["line_adjustments", "order_lines"]);
    });

    test("an ownsOne() part set where the owner held none is inserted under its key, and set back to null it is deleted; each next commit sends nothing", async () => {
        const database = bindStoredOrders();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            // Order 2 holds no shipping address.
            const order = await repository.findOrFail(2);
            const address = ShippingAddress.create("Hull");

            order.setAddress(address);
            repository.stage(order);
            await database.engine.commit();

            expect(database.insertedRowsSoFar().map((inserted) => [inserted.tableName, inserted.cells.get("order_id")])).toEqual([["shipping_addresses", 2]]);

            const writesAfterInsert = database.writeStatements().length;

            repository.stage(order);
            await database.engine.commit();

            expect(database.writeStatements()).toHaveLength(writesAfterInsert);

            order.setAddress(null);
            repository.stage(order);
            await database.engine.commit();

            const addressDelete = database.statements().find((statement) => statement.text.startsWith('delete from "shipping_addresses"'));

            expect(deletedTables(database)).toEqual(["shipping_addresses"]);
            expect(addressDelete?.parameters).toEqual([[address.getId()]]);
            expect(database.engine.isTracked(address)).toBe(false);

            const writesAfterDelete = database.writeStatements().length;

            repository.stage(order);
            await database.engine.commit();

            expect(database.writeStatements()).toHaveLength(writesAfterDelete);
        });
    });

    test("a part the loaded owner no longer holds is deleted after its own parts, and they leave the unit of work", async () => {
        const database = bindStoredOrders();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(1);
            const [removedLine] = order.getLines() as [OrderLine];
            const [removedAdjustment] = removedLine.getAdjustments() as [Adjustment];

            order.removeLine(removedLine);
            repository.stage(order);
            await database.engine.commit();

            expect(deletedTables(database)).toEqual(["line_adjustments", "order_lines"]);
            expect([database.engine.isTracked(removedLine), database.engine.isTracked(removedAdjustment)]).toEqual([false, false]);

            // Its row is gone, and the key it still carries is one the
            // database generated, which cannot be inserted again, so holding
            // it again is refused, naming the deletion, rather than written.
            order.addLine(removedLine);
            repository.stage(order);

            const heldAgain = await failureOf(database.engine.commit());

            expect(heldAgain).toBeInstanceOf(UntrackedRowError);
            expect((heldAgain as UntrackedRowError).reason).toBe("deleted-by-commit");
            expect((heldAgain as UntrackedRowError).message).toContain("a commit of this request deleted its stored row");
        });
    });

    test("a part removal rolled back with its transaction is tracked again, and the next commit deletes it after all", async () => {
        const database = bindStoredOrders();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(1);
            const removedLine = order.getLines()[1] as OrderLine;

            order.removeLine(removedLine);
            await failureOf(database.engine.transactional(async () =>
            {
                repository.stage(order);
                await database.engine.commit();

                throw new Error("the use case failed after its commit");
            }));

            expect(database.engine.isTracked(removedLine)).toBe(true);

            repository.stage(order);
            await database.engine.commit();
        });

        // Had the rollback left the owner recording the parts it held after
        // the removal, this commit would see nothing removed, and the row
        // would stay with no part holding it. Each removal deletes the
        // line's own part rows first, whether it loaded any or not.
        expect(deletedTables(database)).toEqual(["line_adjustments", "order_lines", "line_adjustments", "order_lines"]);
    });

    test("removing a root deletes every part row by its owner, deepest first, and every part it loaded leaves the unit of work", async () => {
        const database = bindStoredOrders();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(1);
            const loadedParts = [...order.getLines(), ...(order.getLines()[0]?.getAdjustments() ?? []), order.getAddress() as ShippingAddress];

            repository.remove(order);
            await database.engine.commit();

            expect(loadedParts.map((part) => database.engine.isTracked(part))).toEqual([false, false, false, false]);
        });

        const adjustmentsDelete = database.writeStatements().find((statementText) => statementText.startsWith('delete from "line_adjustments"'));

        // Every part row goes, those added since the load included: the
        // nested level selects its owners' rows by the root's key.
        expect(deletedTables(database)).toEqual(["shipping_addresses", "line_adjustments", "order_lines", "orders"]);
        expect(adjustmentsDelete).toContain('from "order_lines" where "order_lines"."order_id" = any($');
    });
});

describe("removing a root whose parts are retired, not deleted", () => {
    test("the nested level's DELETE selects its owners' rows retired or not, so a retired line's notes go with the invoice", async () => {
        const database = bindStoredOrders()
            .hold("invoices", [{ id: 7, number: "INV-7" }])
            .hold("invoice_lines", [{ id: 71, invoice_id: 7, label: "live", deleted_at: null }])
            .hold("invoice_line_notes", [{ id: 711, line_id: 71, body: "note" }]);
        const repository = new InvoiceRepository();

        await runInTestRequestScope(async () =>
        {
            repository.remove(await repository.findOrFail(7));
            await database.engine.commit();
        });

        const notesDelete = database.writeStatements().find((statementText) => statementText.startsWith('delete from "invoice_line_notes"'));
        const lineReads = database.statements().filter((statement) => statement.text.startsWith('select "invoice_lines".'));

        // The load hides retired lines, as every read of the table does;
        // the removal must not, or a retired line's notes would stay and
        // the DELETE of its row would fail on them.
        expect(lineReads[0]?.text).toContain('"invoice_lines"."deleted_at" is null');
        expect(deletedTables(database)).toEqual(["invoice_line_notes", "invoice_lines", "invoices"]);
        expect(notesDelete).toContain('from "invoice_lines" where "invoice_lines"."invoice_id" = any($');
        expect(notesDelete).not.toContain("deleted_at");
    });
});

describe("a commit whose COMMIT was lost with its connection", () => {
    test("an owner whose parts changed holds both what it held and what it holds now, so retrying inserts nothing twice and deletes the removed part again", async () => {
        const database = bindStoredOrders();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(1);
            const removedLine = order.getLines()[1] as OrderLine;
            const addedLine = OrderLine.create("added", 1);

            order.removeLine(removedLine);
            order.addLine(addedLine);
            database.failNextStatementContaining("commit", new ConnectionLostError("the fake database", "lost while committing"));
            repository.stage(order);

            expect(await failureOf(database.engine.commit())).toBeInstanceOf(ConnectionLostError);

            // Whether the writes stand is unknown: the added line's INSERT
            // returned its row, so it is tracked as stored, and the removed
            // line is tracked still.
            expect([addedLine.hasId(), database.engine.isTracked(addedLine), database.engine.isTracked(removedLine)]).toEqual([true, true, true]);

            const insertedBefore = database.insertedRowsSoFar().length;
            const deletedBefore = deletedTables(database).length;

            repository.stage(order);
            await database.engine.commit();

            expect(database.insertedRowsSoFar()).toHaveLength(insertedBefore);
            expect(deletedTables(database).slice(deletedBefore)).toEqual(["line_adjustments", "order_lines"]);
        });
    });
});

describe("a part's via column is the framework's", () => {
    test("a part mapping that hands back a via cell of its own never moves the part: a new part takes its owner's key, and a changed cell writes nothing", async () => {
        // The commit fills the via column from the owner that holds the
        // part, so no mapping can move a part to another owner.
        const database = bindStoredOrders();
        const repository = new OwnerClaimingOrderRepository();

        await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(1);

            order.addLine(OrderLine.create("added", 1));
            repository.stage(order);
            await database.engine.commit();

            repository.claimedOrderId = 2;
            repository.stage(order);
            await database.engine.commit();
        });

        expect(database.insertedRowsSoFar().map((inserted) => [inserted.tableName, inserted.cells.get("order_id")])).toEqual([["order_lines", 1]]);
        expect(database.writeStatements().filter((statementText) => statementText.startsWith("update "))).toEqual([]);
    });
});

describe("a part belongs to one owner", () => {
    test("one new part held by two new owners is refused as owned elsewhere, before any statement is sent", async () => {
        const database = bindStoredOrders();
        const repository = new OrderRepository();

        const failure = await runInTestRequestScope(async () =>
        {
            const sharedLine = OrderLine.create("shared", 1);
            const firstOrder = Order.create("R-3");
            const secondOrder = Order.create("R-4");

            firstOrder.addLine(sharedLine);
            secondOrder.addLine(sharedLine);
            repository.stage(firstOrder);
            repository.stage(secondOrder);

            return await failureOf(database.engine.commit());
        });

        expect(failure).toBeInstanceOf(UntrackedRowError);
        expect((failure as UntrackedRowError).reason).toBe("part-owned-elsewhere");
        expect(database.writeStatements()).toEqual([]);
    });

    test("a loaded part moved to another loaded owner, or to a new one, is refused before any statement is sent", async () => {
        const database = bindStoredOrders();
        const repository = new OrderRepository();

        const [movedFailure, takenFailure] = await runInTestRequestScope(async () =>
        {
            const [firstOrder, secondOrder] = await repository.query().where(orders.id.in([1, 2])).orderBy(orders.id.asc()).get() as [Order, Order];
            const movedLine = firstOrder.getLines()[1] as OrderLine;

            // Written where it is held now, the moved line would be deleted
            // where it was loaded.
            firstOrder.removeLine(movedLine);
            secondOrder.addLine(movedLine);
            repository.stage(firstOrder);
            repository.stage(secondOrder);

            const moved = await failureOf(database.engine.commit());

            database.engine.discard();
            secondOrder.removeLine(movedLine);

            const newOrder = Order.create("R-3");

            newOrder.addLine(movedLine);
            repository.stage(newOrder);

            return [moved, await failureOf(database.engine.commit())];
        });

        expect([(movedFailure as UntrackedRowError).reason, (takenFailure as UntrackedRowError).reason]).toEqual(["part-owned-elsewhere", "part-owned-elsewhere"]);
        expect(database.writeStatements()).toEqual([]);
    });
});

describe("a duplicate key", () => {
    test("a violation of a key the repository translates becomes its own error, carrying the violation", async () => {
        const violation = uniqueViolation("products_sku_key");
        const database = bindStoredOrders().failStatementsContaining('insert into "products"', violation);
        const repository = new ProductRepository();

        const failure = await runInTestRequestScope(async () =>
        {
            repository.stage(Product.create("sku-1"));

            return await failureOf(database.engine.commit());
        });

        expect(failure).toBeInstanceOf(DuplicateSkuError);
        expect((failure as Error).cause).toBe(violation);
    });

    test("a table with translations takes one row per INSERT, so a violation names its own object, while one without them batches its held keys", async () => {
        const database = bindStoredOrders();
        const productRepository = new ProductRepository();
        const tagRepository = new TagRepository();

        await runInTestRequestScope(async () =>
        {
            productRepository.stage(Product.create("sku-1"));
            productRepository.stage(Product.create("sku-2"));
            tagRepository.stage(Tag.create("blue"));
            tagRepository.stage(Tag.create("green"));
            await database.engine.commit();
        });

        expect(database.writeStatements().map((statementText) => /^insert into "([^"]+)"/.exec(statementText)?.[1])).toEqual(["products", "products", "tags"]);
        expect(database.insertedRowsSoFar().filter((inserted) => inserted.tableName === "tags")).toHaveLength(2);
    });

    test("a new object meeting a stored primary key is UntrackedRowError, carrying the violation", async () => {
        const violation = uniqueViolation("tags_pkey");
        const database = bindStoredOrders().failStatementsContaining('insert into "tags"', violation);
        const repository = new TagRepository();

        const failure = await runInTestRequestScope(async () =>
        {
            repository.stage(Tag.create("blue"));

            return await failureOf(database.engine.commit());
        });

        expect(failure).toBeInstanceOf(UntrackedRowError);
        expect((failure as UntrackedRowError).reason).toBe("primary-key-collision");
        expect((failure as Error).cause).toBe(violation);
    });
});

describe("the request-end report", () => {
    test("counts an owner whose parts changed unstaged, but not an aggregate inserted and left alone, nor the changed parts of a staged aggregate", async () => {
        const transport = captureLogs();
        const database = bindStoredOrders();
        const repository = new OrderRepository();
        const reports = (): readonly (readonly [unknown, unknown])[] => transport.records()
            .filter((record) => "changedObjectCount" in record.context || "stagedWriteCount" in record.context)
            .map((record) => [record.context["changedObjectsByTable"] ?? null, record.context["stagedWritesByTable"] ?? null] as const);

        await inCompletedScope(async () =>
        {
            const order = Order.create("R-3");

            order.addLine(OrderLine.create("d", 1));
            repository.stage(order);
            await database.engine.commit();
        });

        expect(reports()).toEqual([]);

        await inCompletedScope(async () =>
        {
            const order = await repository.findOrFail(2);

            order.addLine(OrderLine.create("unstaged", 1));
        });

        expect(reports()).toEqual([[{ orders: 1 }, null]]);

        transport.clear();

        await inCompletedScope(async () =>
        {
            const order = await repository.findOrFail(2);

            (order.getLines()[0] as OrderLine).setQuantity(5);
            repository.stage(order);
        });

        // The staged aggregate's commit would have written its parts, so
        // only the commit it never had is reported.
        expect(reports()).toEqual([[null, { orders: 1 }]]);
    });

    test("a changed part of a part is written with its staged aggregate, so it is not reported, and is reported under its own table when the aggregate is not staged", async () => {
        const transport = captureLogs();
        bindStoredOrders();
        const repository = new OrderRepository();
        const reports = (): readonly (readonly [unknown, unknown])[] => transport.records()
            .filter((record) => "changedObjectCount" in record.context || "stagedWriteCount" in record.context)
            .map((record) => [record.context["changedObjectsByTable"] ?? null, record.context["stagedWritesByTable"] ?? null] as const);
        const changeAdjustment = (order: Order): void =>
        {
            // Order 1's line 11 owns adjustment 111: two levels below the root.
            (order.getLines()[0]?.getAdjustments()[0] as Adjustment).setAmount(-7);
        };

        await inCompletedScope(async () =>
        {
            const order = await repository.findOrFail(1);

            changeAdjustment(order);
            repository.stage(order);
        });

        expect(reports()).toEqual([[null, { orders: 1 }]]);

        transport.clear();

        await inCompletedScope(async () =>
        {
            changeAdjustment(await repository.findOrFail(1));
        });

        expect(reports()).toEqual([[{ line_adjustments: 1 }, null]]);
    });
});
