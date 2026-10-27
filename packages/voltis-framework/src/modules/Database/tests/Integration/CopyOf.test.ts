import { afterEach, describe, expect, test } from "bun:test";

import { RequestOwnedObjectError } from "@voltis/modules/Database/Errors/RequestOwnedObjectError";
import { UncopyableEntityError } from "@voltis/modules/Database/Errors/UncopyableEntityError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { belongsTo } from "@voltis/modules/Database/Orm/Helpers/belongsTo";
import { copyOf } from "@voltis/modules/Database/Orm/Helpers/copyOf";
import { ownsMany } from "@voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "@voltis/modules/Database/Orm/Helpers/parts";
import { relations } from "@voltis/modules/Database/Orm/Helpers/relations";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { bytea } from "@voltis/modules/Database/Schema/Helpers/bytea";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Entity } from "@voltis/modules/Domain/Entity";
import { Identity } from "@voltis/modules/Domain/Identity";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInEndingTestRequestScope, runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * `copyOf()`, the way a request's data is handed on: to a cache, or to
 * code that runs after the request. An object the ORM hands out is
 * usable only in its own request, a spread keeps the documents and
 * relation rows it holds their request's own, and `structuredClone()`
 * refuses such an object, so `copyOf()` is the one copy with nothing of
 * the request in it: plain data, copied at every depth, readable from
 * anywhere and at any time, and tracked by no unit of work. It is made
 * in the row's own request, the only one that may read the row, and it
 * refuses an entity, since a copy of an entity's fields would not be the
 * entity.
 */

const authors = table("authors", { id: idPrimaryKey(), name: text().unique() });
const documents = table("documents", {
    id: idPrimaryKey(),
    title: text(),
    authorId: foreignId((): ReferencedColumn => authors.id),
    settings: jsonb<{ colour: string; labels: string[] }>(),
    tags: text().array(),
    payload: bytea(),
});
const orders = table("orders", { id: idPrimaryKey(), reference: text() });
const orderLines = table("order_lines", { id: idPrimaryKey(), orderId: foreignId((): ReferencedColumn => orders.id), sku: text() });

class AuthorRepository extends TableRepository<typeof authors>
{
    protected readonly table = authors;
}

class DocumentRepository extends TableRepository<typeof documents>
{
    protected readonly table = documents;

    public readonly relations = relations(documents, { author: belongsTo(authors, documents.authorId) });
}

class OrderLine extends Entity<number>
{
    private readonly sku: string;

    private constructor(identity: Identity<number>, sku: string)
    {
        super(identity);
        this.sku = sku;
    }

    public static reconstitute(id: number, sku: string): OrderLine
    {
        return new OrderLine(Identity.of(id), sku);
    }

    public getSku(): string
    {
        return this.sku;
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
}

type OrderParts = { readonly lines: OrderLine[] };

class OrderRepository extends AggregateRepository<typeof orders, Order, OrderParts>
{
    protected readonly table = orders;

    protected override readonly parts = parts(orders, {
        lines: ownsMany(orderLines, {
            via: orderLines.orderId,
            children: (order: Order) => order.getLines(),
            toDomain: (row) => OrderLine.reconstitute(row.id, row.sku),
            toRow: (line) => ({ sku: line.getSku() }),
        }),
    });

    protected toDomain(row: InferRow<typeof orders>, orderParts: OrderParts): Order
    {
        return Order.reconstitute(row.id, row.reference, orderParts.lines);
    }

    protected toRow(order: Order): InferInsert<typeof orders>
    {
        return { reference: order.getReference() };
    }
}

const documentRepository = new DocumentRepository();
const authorRepository = new AuthorRepository();
const orderRepository = new OrderRepository();
const boundDatabases: FakeOrmDatabase[] = [];

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind()
        .hold("authors", [{ id: 7, name: "Ann" }])
        .hold("documents", [{
            id: 1,
            title: "Notes",
            author_id: 7,
            settings: { colour: "blue", labels: ["work"] },
            tags: ["draft"],
            payload: new Uint8Array([1, 2, 3]),
        }])
        .hold("orders", [{ id: 1, reference: "ORD-SECRET" }])
        .hold("order_lines", [{ id: 11, order_id: 1, sku: "SKU-SECRET" }]);

    boundDatabases.push(database);

    return database;
}

/** The plain values the held document carries, as a copy holds them. */
const DOCUMENT_VALUES = {
    id: 1,
    title: "Notes",
    authorId: 7,
    settings: { colour: "blue", labels: ["work"] },
    tags: ["draft"],
    payload: new Uint8Array([1, 2, 3]),
};

describe("a copy of a row", () => {
    test("holds the row's values, and its documents, arrays, bytes and loaded relation's row are copies of their own", async () => {
        bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const row = await documentRepository.with(documentRepository.relations.author).findOrFail(1);
            const copy = copyOf(row);

            expect(copy).toEqual({ ...DOCUMENT_VALUES, author: { id: 7, name: "Ann" } });
            expect([copy === row, copy.settings === row.settings, copy.settings.labels === row.settings.labels]).toEqual([false, false, false]);
            expect([copy.tags === row.tags, copy.payload === row.payload, copy.author === row.author]).toEqual([false, false, false]);
        });
    });

    test("is readable from another request, from code no request runs, and after its request has ended", async () => {
        bindDatabase();

        const copy = await runInEndingTestRequestScope(async () => copyOf(await documentRepository.findOrFail(1)));

        expect(copy).toEqual(DOCUMENT_VALUES);
        expect(await runInTestRequestScope(() => JSON.stringify(copy.settings))).toBe(JSON.stringify(DOCUMENT_VALUES.settings));
    });

    test("shares nothing with the row: changing either leaves the other as it was, and the row's commit writes nothing the copy was given", async () => {
        const database = bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const row = await documentRepository.findOrFail(1);
            const copy = copyOf(row);

            copy.title = "EDITED-COPY";
            copy.settings.labels.push("EDITED-COPY");
            row.settings.colour = "edited-row";

            expect([row.title, row.settings.labels]).toEqual(["Notes", ["work"]]);
            expect(copy.settings.colour).toBe("blue");

            documentRepository.stage(row);
            await database.engine.commit();
        });

        const [update] = database.statements().filter((statement) => statement.text.startsWith('update "documents"'));

        expect(JSON.stringify(update?.parameters)).toContain("edited-row");
        expect(JSON.stringify(update?.parameters)).not.toContain("EDITED-COPY");
    });

    test("can be cloned and frozen, which the row itself refuses", async () => {
        bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const row = await documentRepository.findOrFail(1);
            const copy = copyOf(row);

            expect(() => structuredClone(row)).toThrow();
            expect(() => Object.freeze(row)).toThrow(TypeError);
            expect(structuredClone(copy)).toEqual(DOCUMENT_VALUES);
            expect(Object.isFrozen(Object.freeze(copy))).toBe(true);
        });
    });

    test("is plain data no unit of work tracks, so staging it is refused", async () => {
        const database = bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const copy = copyOf(await documentRepository.findOrFail(1));

            expect(FailureCapture.thrown(() => documentRepository.stage(copy), UntrackedRowError).reason).toBe("not-request-owned");

            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
    });

    test("of a row from make(), and of a row an upsert handed back, is made the same way", async () => {
        bindDatabase();

        const [madeCopy, upsertedCopy] = await runInEndingTestRequestScope(async () => [
            copyOf(documentRepository.make({ title: "Made", authorId: 7, settings: { colour: "red", labels: [] }, tags: [], payload: new Uint8Array([9]) })),
            copyOf(await authorRepository.firstOrCreate({ name: "Ben" })),
        ] as const);

        expect(madeCopy).toEqual({ title: "Made", authorId: 7, settings: { colour: "red", labels: [] }, tags: [], payload: new Uint8Array([9]) });
        expect(upsertedCopy.name).toBe("Ben");
    });

    test("of a value built from a row — a DTO holding a document read off it — is copied through what it holds", async () => {
        bindDatabase();

        const dto = await runInEndingTestRequestScope(async () =>
        {
            const row = await documentRepository.findOrFail(1);

            return copyOf({ title: row.title, settings: row.settings });
        });

        expect(dto).toEqual({ title: "Notes", settings: { colour: "blue", labels: ["work"] } });
    });

    test("of a row read outside any request, which is plain already, copies it like any plain value", async () => {
        bindDatabase();

        const row = await documentRepository.findOrFail(1);
        const copy = copyOf(row);

        expect(copy).toEqual(DOCUMENT_VALUES);
        expect(copy.settings).not.toBe(row.settings);
    });
});

describe("what copyOf() refuses", () => {
    test("another request's row is refused by that row's own RequestOwnedObjectError, wherever the copy is asked for", async () => {
        bindDatabase();

        const loadedElsewhere = await runInTestRequestScope(async () => await documentRepository.findOrFail(1));
        const endedRow = await runInEndingTestRequestScope(async () => await documentRepository.findOrFail(1));

        const fromAnotherRequest = await runInTestRequestScope(() => FailureCapture.thrown(() => copyOf(loadedElsewhere), RequestOwnedObjectError));
        const fromNoRequest = FailureCapture.thrown(() => copyOf(loadedElsewhere), RequestOwnedObjectError);
        const afterItsRequestEnded = FailureCapture.thrown(() => copyOf(endedRow), RequestOwnedObjectError);

        expect([fromAnotherRequest.reason, fromNoRequest.reason, afterItsRequestEnded.reason]).toEqual(["other-request", "outside-request", "request-ended"]);
    });

    test("an aggregate root is refused with UncopyableEntityError, naming its class and nothing it holds", async () => {
        bindDatabase();

        const refusal = await runInTestRequestScope(async () =>
        {
            const order = await orderRepository.findOrFail(1);

            return FailureCapture.thrown(() => copyOf(order), UncopyableEntityError);
        });

        expect(refusal.entityName).toBe("Order");
        expect(refusal.message).not.toContain("ORD-SECRET");
    });

    test("a part inside the value it is asked to copy is refused as well", async () => {
        bindDatabase();

        const refusal = await runInTestRequestScope(async () =>
        {
            const order = await orderRepository.findOrFail(1);

            return FailureCapture.thrown(() => copyOf({ reference: order.getReference(), lines: order.getLines() }), UncopyableEntityError);
        });

        expect(refusal.entityName).toBe("OrderLine");
        expect(refusal.message).not.toContain("SKU-SECRET");
    });
});
