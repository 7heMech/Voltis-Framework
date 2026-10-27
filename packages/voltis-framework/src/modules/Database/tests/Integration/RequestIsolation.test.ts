import { inspect } from "node:util";

import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestOwnedObjectError } from "@voltis/modules/Database/Errors/RequestOwnedObjectError";
import { belongsTo } from "@voltis/modules/Database/Orm/Helpers/belongsTo";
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
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInEndingTestRequestScope, runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { RequestOwnedObjectReason } from "@voltis/modules/Database/Types/RequestOwnedObjectReason";

/**
 * The isolation suite: every kind of object the ORM hands out — a row, a
 * relation's row, a jsonb document and the arrays inside it, an array
 * cell, an aggregate root and its part, a row from `make()`, a row an
 * upsert handed back, an entity built in the request — tried with every
 * kind of access from every place code can run outside its request:
 * another request, code no request runs, another request's
 * `runOutside()` work, and anywhere once the request has ended. Each
 * access must be refused, or answer with nothing of the object, and
 * nothing written from outside may reach the owning request. Inside its
 * own request, and in work that request runs outside its frame, the
 * object is the object it stands for. The verbs that take an object are
 * covered by `RepositoryOwnershipGate`, and the hostile property names
 * by `RequestOwnedObjects`; this suite is the one place every crossing
 * point is tried together.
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

    public static create(sku: string): OrderLine
    {
        return new OrderLine(Identity.pending(), sku);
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

/** Every value the objects hold, none of which may reach code outside their request. */
const SECRETS: readonly string[] = [
    "SECRET-TITLE", "SECRET-AUTHOR", "SECRET-COLOUR", "SECRET-LABEL", "SECRET-TAG", "SECRET-REFERENCE",
    "SECRET-SKU", "SECRET-MADE", "SECRET-UPSERTED", "SECRET-BUILT", "83, 69, 67",
];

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
        .hold("authors", [{ id: 7, name: "SECRET-AUTHOR" }])
        .hold("documents", [{
            id: 1,
            title: "SECRET-TITLE",
            author_id: 7,
            settings: { colour: "SECRET-COLOUR", labels: ["SECRET-LABEL"] },
            tags: ["SECRET-TAG"],
            payload: new Uint8Array([83, 69, 67]),
        }])
        .hold("orders", [{ id: 1, reference: "SECRET-REFERENCE" }])
        .hold("order_lines", [{ id: 11, order_id: 1, sku: "SECRET-SKU" }]);

    boundDatabases.push(database);

    return database;
}

/** Every kind of object the ORM hands out, as one request holds it. */
type OwnedObjects = Readonly<Record<string, object>>;

/** The objects, made in a request over `owningStore`, which is ended afterwards when `ends` says so. */
async function objectsOwnedByOneRequest(owningStore: RequestScopedInstanceStore, ends: boolean): Promise<OwnedObjects>
{
    const obtain = async (): Promise<OwnedObjects> =>
    {
        const row = await documentRepository.with(documentRepository.relations.author).findOrFail(1);
        const order = await orderRepository.findOrFail(1);

        return {
            "a loaded row": row,
            "a relation's row": row.author as object,
            "a jsonb document": row.settings,
            "an array inside a document": row.settings.labels,
            "an array cell": row.tags,
            "an aggregate root": order,
            "a part": order.getLines()[0] as object,
            "a row from make()": documentRepository.make({ title: "SECRET-MADE", authorId: 7, settings: { colour: "SECRET-MADE", labels: [] }, tags: [], payload: new Uint8Array() }),
            "a row an upsert handed back": await authorRepository.firstOrCreate({ name: "SECRET-UPSERTED" }),
            "an entity built in the request": OrderLine.create("SECRET-BUILT"),
        };
    };

    return ends
        ? await runInEndingTestRequestScope(async () => await obtain())
        : await runInTestRequestScope(async () => await obtain(), { store: owningStore });
}

type ObjectAccess = (owned: Record<PropertyKey, unknown>) => unknown;

/** Every kind of access code makes of an object: reads, a write, the promise read, serialising, copying, inspecting. */
const ACCESSES: Readonly<Record<string, ObjectAccess>> = {
    "a read of every key": (owned) => Object.keys(owned).map((key) => owned[key]),
    "a write": (owned) =>
    {
        owned["sneaked"] = "written from outside";
    },
    "the read a promise makes": (owned) => owned["then"],
    "JSON.stringify()": (owned) => JSON.stringify(owned),
    "a spread copy": (owned) => ({ ...owned }),
    "Object.getOwnPropertyDescriptors()": (owned) => Object.getOwnPropertyDescriptors(owned),
    "inspect()": (owned) => inspect(owned, { depth: 6 }),
};

/** A place code runs outside the object's request, and the refusal it meets there. */
type OutsidePlace = readonly [string, (access: () => unknown) => Promise<unknown> | unknown, RequestOwnedObjectReason];

/** What one access in one place gave: a value or a failure, rendered so a leaked value would show in it. */
type RenderedOutcome = { readonly threw: boolean; readonly reason: RequestOwnedObjectReason | null; readonly rendering: string };

function outcomeOf(access: () => unknown): RenderedOutcome
{
    try
    {
        const value = access();

        return { threw: false, reason: null, rendering: inspect(value, { depth: 6 }) };
    }
    catch (failure)
    {
        return {
            threw: true,
            reason: failure instanceof RequestOwnedObjectError ? failure.reason : null,
            rendering: failure instanceof Error ? `${failure.name}: ${failure.message}` : String(failure),
        };
    }
}

describe.each([
    ["while their request runs", false],
    ["once their request has ended", true],
] as const)("objects the ORM handed out, %s", (_when, ends) => {
    const outsidePlaces: readonly OutsidePlace[] = [
        ["another request", (access) => runInTestRequestScope(access), ends ? "request-ended" : "other-request"],
        ["code no request runs", (access) => access(), ends ? "request-ended" : "outside-request"],
        ["another request's runOutside() work", (access) => runInTestRequestScope(() => RequestScope.runOutside(access)), ends ? "request-ended" : "other-request"],
    ];

    describe.each(outsidePlaces)("from %s", (_place, runThere, expectedReason) => {
        test.each(Object.entries(ACCESSES))("%s is refused for every kind of object, or answers with nothing of it", async (accessName, access) => {
            bindDatabase();
            const owned = await objectsOwnedByOneRequest(new RequestScopedInstanceStore(), ends);

            for (const [kind, object] of Object.entries(owned))
            {
                const outcome = await runThere(() => outcomeOf(() => access(object as Record<PropertyKey, unknown>))) as RenderedOutcome;

                for (const secret of SECRETS)
                {
                    expect(`${kind}: ${outcome.rendering}`).not.toContain(secret);
                }

                if (accessName === "a write")
                {
                    expect(`${kind}: ${String(outcome.threw)}`).toBe(`${kind}: true`);
                }

                if (outcome.threw)
                {
                    expect(`${kind}: ${String(outcome.reason)}`).toBe(`${kind}: ${expectedReason}`);
                }
            }
        });
    });
});

describe("nothing done from outside a request reaches it", () => {
    test("writes tried from every outside place are refused, so the owning request still holds its values, and its commit writes nothing", async () => {
        const database = bindDatabase();
        const owningStore = new RequestScopedInstanceStore();
        const owned = await objectsOwnedByOneRequest(owningStore, false);
        const row = owned["a loaded row"] as Record<string, unknown>;
        const document = owned["a jsonb document"] as Record<string, unknown>;
        const tags = owned["an array cell"] as unknown[];

        for (const runThere of [
            (attempt: () => void) => runInTestRequestScope(attempt),
            (attempt: () => void) => attempt(),
            (attempt: () => void) => runInTestRequestScope(() => RequestScope.runOutside(attempt)),
        ])
        {
            await runThere(() => outcomeOf(() =>
            {
                row["title"] = "written from outside";
            }));
            await runThere(() => outcomeOf(() =>
            {
                document["colour"] = "written from outside";
            }));
            await runThere(() => outcomeOf(() => tags.push("written from outside")));
        }

        await runInTestRequestScope(async () =>
        {
            expect([row["title"], document["colour"], [...tags]]).toEqual(["SECRET-TITLE", "SECRET-COLOUR", ["SECRET-TAG"]]);

            documentRepository.stage(row as never);
            await database.engine.commit();
        }, { store: owningStore });

        expect(database.writeStatements().filter((statementText) => statementText.startsWith('update "documents"'))).toEqual([]);
    });
});

describe("inside their own request, objects are the objects they stand for", () => {
    test("every access answers with the object's values, in the request and in work it runs outside its frame", async () => {
        bindDatabase();
        const owningStore = new RequestScopedInstanceStore();
        const owned = await objectsOwnedByOneRequest(owningStore, false);
        const row = owned["a loaded row"] as Record<string, unknown>;

        const [inTheRequest, inItsRunOutsideWork] = await runInTestRequestScope(async () => [
            JSON.stringify(row),
            await RequestScope.runOutside(() => JSON.stringify(row)),
        ], { store: owningStore });

        expect(inTheRequest).toContain("SECRET-TITLE");
        expect(inTheRequest).toContain("SECRET-COLOUR");
        expect(inItsRunOutsideWork).toBe(inTheRequest);
    });

    test("a document and an array are handed out as the same owned value each read, still arrays where they were, and edits made in place are written", async () => {
        const database = bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const row = await documentRepository.findOrFail(1);

            expect(row.settings).toBe(row.settings);
            expect(row.settings.labels).toBe(row.settings.labels);
            expect([Array.isArray(row.tags), Array.isArray(row.settings.labels)]).toEqual([true, true]);

            row.settings.colour = "edited in place";
            row.settings.labels.push("added in place");
            documentRepository.stage(row);
            await database.engine.commit();
        });

        const [update] = database.statements().filter((statement) => statement.text.startsWith('update "documents"'));

        expect(update?.text).toContain('"settings" = $1');
        expect(JSON.stringify(update?.parameters[0])).toContain("edited in place");
        expect(JSON.stringify(update?.parameters[0])).toContain("added in place");
    });

    test("a property's descriptor hands out the same owned value a read does, so no raw cell leaves through it", async () => {
        bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const row = await documentRepository.findOrFail(1);

            expect(Object.getOwnPropertyDescriptor(row, "settings")?.value).toBe(row.settings);
            expect(Object.getOwnPropertyDescriptors(row).tags.value).toBe(row.tags);
        });
    });

    test("a bytes cell is handed out as a copy each read, so an edit to a copy writes nothing, and a new value assigned is written", async () => {
        const database = bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const row = await documentRepository.findOrFail(1);
            const firstRead = row.payload;

            expect(firstRead).not.toBe(row.payload);
            firstRead[0] = 0;
            expect([...row.payload]).toEqual([83, 69, 67]);

            documentRepository.stage(row);
            await database.engine.commit();
            expect(database.writeStatements()).toEqual([]);

            row.payload = new Uint8Array([1, 2, 3]);
            documentRepository.stage(row);
            await database.engine.commit();
        });

        expect(database.writeStatements().filter((statementText) => statementText.startsWith('update "documents"'))).toHaveLength(1);
    });
});
