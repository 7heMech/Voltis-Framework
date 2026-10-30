import { inspect, types } from "node:util";

import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestOwnedObjectError } from "@voltis/modules/Database/Errors/RequestOwnedObjectError";
import { belongsTo } from "@voltis/modules/Database/Orm/Helpers/belongsTo";
import { copyOf } from "@voltis/modules/Database/Orm/Helpers/copyOf";
import { ownsMany } from "@voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "@voltis/modules/Database/Orm/Helpers/parts";
import { relations } from "@voltis/modules/Database/Orm/Helpers/relations";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { RequestOwnedObjectMarker } from "@voltis/modules/Database/Orm/UnitOfWork/RequestOwnedObjectMarker";
import { bytea } from "@voltis/modules/Database/Schema/Helpers/bytea";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Entity } from "@voltis/modules/Domain/Entity";
import { Identity } from "@voltis/modules/Domain/Identity";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { GarbageCollectionProbe } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { flushTestLogger, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInEndingTestRequestScope, runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { RequestOwnedObjectReason } from "@voltis/modules/Database/Types/RequestOwnedObjectReason";

/**
 * The isolation suite: every kind of object the ORM hands out — a row, a
 * relation's row, a jsonb document and the arrays inside it, an array
 * cell, an aggregate root and its part, a row from `make()`, a row an
 * upsert handed back, an entity built in the request, and a `Map` or a
 * `Set` an entity holds, with a value read out of the `Map` — tried with every
 * kind of access from every place code can run outside its request:
 * another request, code no request runs, another request's
 * `runOutside()` work, and anywhere once the request has ended. Each
 * access must be refused, or answer with nothing of the object, and
 * nothing written from outside may reach the owning request. Inside its
 * own request, and in work that request runs outside its frame, the
 * object is the object it stands for. The way in is tried too: a value
 * stored on an object — assigned to it, given to `make()`, set in an
 * entity's constructor — is stored as a copy, so nothing another request
 * holds is ever part of an object it does not own. The verbs that take
 * an object are covered by `RepositoryOwnershipGate`, and the hostile
 * property names by `RequestOwnedObjects`; this suite is the one place
 * every crossing point is tried together.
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

/** An entity holding a Set, a Map and a Date, as domain code holds collections and times. */
class Team extends Entity<number>
{
    private readonly members: Set<string>;
    private readonly roles: Map<string, { since: string }>;
    private formedOn: Date;

    private constructor(identity: Identity<number>, members: Set<string>, roles: Map<string, { since: string }>, formedOn: Date)
    {
        super(identity);
        this.members = members;
        this.roles = roles;
        this.formedOn = formedOn;
    }

    public static form(members: Set<string>, roles: Map<string, { since: string }>, formedOn: Date): Team
    {
        return new Team(Identity.of(1), members, roles, formedOn);
    }

    public getMembers(): Set<string>
    {
        return this.members;
    }

    public getRoles(): Map<string, { since: string }>
    {
        return this.roles;
    }

    public getFormedOn(): Date
    {
        return this.formedOn;
    }

    public refound(formedOn: Date): void
    {
        this.formedOn = formedOn;
    }
}

/** A team whose every value is a secret, built in the calling code's request. */
function secretTeam(): Team
{
    return Team.form(new Set(["SECRET-MEMBER"]), new Map([["SECRET-ROLE", { since: "SECRET-SINCE" }]]), new Date(Date.UTC(1999, 11, 31)));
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
    "SECRET-SKU", "SECRET-MADE", "SECRET-UPSERTED", "SECRET-BUILT", "83, 69, 67", "SECRET-MEMBER", "SECRET-ROLE", "SECRET-SINCE",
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
/** The UPDATE a commit sent for the documents table, which a case asserts was sent. */
function documentUpdateSent(database: FakeOrmDatabase): { readonly text: string; readonly parameters: readonly unknown[] }
{
    const [update] = database.statements().filter((statement) => statement.text.startsWith('update "documents"'));

    if (update === undefined)
    {
        throw new Error("The commit sent no UPDATE of documents.");
    }

    return update;
}

async function objectsOwnedByOneRequest(owningStore: RequestScopedInstanceStore, ends: boolean): Promise<OwnedObjects>
{
    const obtain = async (): Promise<OwnedObjects> =>
    {
        const row = await documentRepository.with(documentRepository.relations.author).findOrFail(1);
        const order = await orderRepository.findOrFail(1);
        const team = secretTeam();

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
            "a Set an entity holds": team.getMembers(),
            "a Map an entity holds": team.getRoles(),
            "a value read out of an entity's Map": team.getRoles().get("SECRET-ROLE") as object,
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

    test("__proto__ read through an object answers its prototype, as Object.getPrototypeOf() does, since no request owns a prototype, while a key named __proto__ is a value, handed out owned", async () => {
        bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const row = await documentRepository.findOrFail(1);
            const team = secretTeam();
            const holders: readonly object[] = [row, row.settings, row.tags, team, team.getMembers(), team.getRoles()];

            expect(holders.map((holder) => Reflect.get(holder, "__proto__") === Object.getPrototypeOf(holder))).toEqual([true, true, true, true, true, true]);
            expect(holders.map((holder) => RequestOwnedObjectMarker.marks(Reflect.get(holder, "__proto__")))).toEqual([false, false, false, false, false, false]);

            row.settings = JSON.parse('{ "colour": "plain", "labels": [], "__proto__": { "planted": true } }') as { colour: string; labels: string[] };

            const plantedValue = Reflect.get(row.settings, "__proto__") as { readonly planted: boolean };

            expect([plantedValue.planted, RequestOwnedObjectMarker.marks(plantedValue), Object.getPrototypeOf(row.settings) === Object.prototype]).toEqual([true, true, true]);
        });
    });

    test("a bytes cell is handed out as a copy each read, so an edit to a copy writes nothing, and a new value assigned is written", async () => {
        const database = bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const row = await documentRepository.findOrFail(1);
            const firstRead = row.payload;

            expect(firstRead).not.toBe(row.payload);
            // @ts-expect-error — a bytes cell is typed read-only, since an edit made in place changes only the copy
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

    test("a value stored on a row is stored as a copy, so the caller's own object, edited afterwards, leaves the row as it was", async () => {
        const database = bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const row = await documentRepository.findOrFail(1);
            const settings = { colour: "STORED", labels: ["STORED"] };
            const tags = ["STORED"];
            const payload = new Uint8Array([1, 2, 3]);

            row.settings = settings;
            row.tags = tags;
            row.payload = payload;
            settings.colour = "EDITED-AFTER";
            settings.labels.push("EDITED-AFTER");
            tags.push("EDITED-AFTER");
            payload[0] = 99;

            expect([row.settings, [...row.tags], [...row.payload]]).toEqual([{ colour: "STORED", labels: ["STORED"] }, ["STORED"], [1, 2, 3]]);

            documentRepository.stage(row);
            await database.engine.commit();
        });

        const update = documentUpdateSent(database);

        expect(JSON.stringify(update.parameters)).toContain("STORED");
        expect(JSON.stringify(update.parameters)).not.toContain("EDITED-AFTER");
        expect(update.parameters.find((parameter) => parameter instanceof Uint8Array)).toEqual(new Uint8Array([1, 2, 3]));
    });

    test("a document read off one row and stored on another is copied, so an edit made through one leaves the other", async () => {
        bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const row = await documentRepository.findOrFail(1);
            const made = documentRepository.make({ title: "Made", authorId: 7, settings: row.settings, tags: row.tags, payload: new Uint8Array() });

            made.settings.colour = "EDITED-ON-THE-MADE-ROW";
            made.settings.labels.push("EDITED-ON-THE-MADE-ROW");

            expect(row.settings).toEqual({ colour: "SECRET-COLOUR", labels: ["SECRET-LABEL"] });
            expect(made.settings).not.toBe(row.settings);
        });
    });

    test("a row or an entity of the request keeps its identity wherever it is stored: a part given to another root is that part", async () => {
        bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const order = await orderRepository.findOrFail(1);
            const line = order.getLines()[0] as OrderLine;
            const anotherRoot = Order.reconstitute(2, "SECRET-REFERENCE", [line]);

            expect(anotherRoot.getLines()[0]).toBe(line);
            expect(anotherRoot.getLines()).not.toBe(order.getLines());
        });
    });

    test("request input, which is frozen, is stored as a copy the row can edit in place", async () => {
        const database = bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const row = await documentRepository.findOrFail(1);
            const input = Object.freeze({ colour: "FROM-INPUT", labels: Object.freeze(["FROM-INPUT"]) as string[] });

            row.settings = input;
            row.settings.colour = "EDITED-IN-PLACE";
            row.settings.labels.push("EDITED-IN-PLACE");

            expect(input).toEqual({ colour: "FROM-INPUT", labels: ["FROM-INPUT"] });

            documentRepository.stage(row);
            await database.engine.commit();
        });

        expect(JSON.stringify(documentUpdateSent(database).parameters)).toContain("EDITED-IN-PLACE");
    });
});

describe("nothing another request holds is part of an object it does not own", () => {
    test("a document, an array and bytes stored on a row are copies, so another request changing the objects the owner kept changes nothing its commit writes", async () => {
        const database = bindDatabase();
        const owningStore = new RequestScopedInstanceStore();
        // What the owner keeps, where another request reaches it: a cache, say.
        const kept = { settings: { colour: "OWNER-COLOUR", labels: ["OWNER-LABEL"] }, tags: ["OWNER-TAG"], payload: new Uint8Array([1, 2, 3]) };

        await runInTestRequestScope(async () =>
        {
            const row = await documentRepository.findOrFail(1);

            row.settings = kept.settings;
            row.tags = kept.tags;
            row.payload = kept.payload;
            documentRepository.stage(row);
        }, { store: owningStore });

        await runInTestRequestScope(() =>
        {
            kept.settings.colour = "WRITTEN-BY-ANOTHER-REQUEST";
            kept.settings.labels.push("WRITTEN-BY-ANOTHER-REQUEST");
            kept.tags.push("WRITTEN-BY-ANOTHER-REQUEST");
            kept.payload[0] = 99;
        });

        await runInTestRequestScope(async () => await database.engine.commit(), { store: owningStore });

        const update = documentUpdateSent(database);

        expect(JSON.stringify(update.parameters)).toContain("OWNER-COLOUR");
        expect(JSON.stringify(update.parameters)).not.toContain("WRITTEN-BY-ANOTHER-REQUEST");
        expect(update.parameters.find((parameter) => parameter instanceof Uint8Array)).toEqual(new Uint8Array([1, 2, 3]));
    });

    test("make() stores copies of the values it is given, so its INSERT carries them as they were given", async () => {
        const database = bindDatabase();
        const owningStore = new RequestScopedInstanceStore();
        const kept = { settings: { colour: "OWNER-COLOUR", labels: [] as string[] }, payload: new Uint8Array([4, 5]) };

        await runInTestRequestScope(() =>
        {
            documentRepository.stage(documentRepository.make({ title: "Made", authorId: 7, settings: kept.settings, tags: [], payload: kept.payload }));
        }, { store: owningStore });

        await runInTestRequestScope(() =>
        {
            kept.settings.colour = "WRITTEN-BY-ANOTHER-REQUEST";
            kept.payload[0] = 99;
        });

        await runInTestRequestScope(async () => await database.engine.commit(), { store: owningStore });

        const [insert] = database.statements().filter((statement) => statement.text.startsWith('insert into "documents"'));

        expect(JSON.stringify(insert?.parameters)).toContain("OWNER-COLOUR");
        expect(JSON.stringify(insert?.parameters)).not.toContain("WRITTEN-BY-ANOTHER-REQUEST");
        expect(insert?.parameters.find((parameter) => parameter instanceof Uint8Array)).toEqual(new Uint8Array([4, 5]));
    });

    test("an entity's constructor stores a copy of what it is given, so another request changing the caller's array leaves the entity as it was", async () => {
        bindDatabase();
        const owningStore = new RequestScopedInstanceStore();
        const keptLines: OrderLine[] = [];

        const order = await runInTestRequestScope(() =>
        {
            keptLines.push(OrderLine.create("SECRET-SKU"));

            return Order.reconstitute(3, "SECRET-REFERENCE", keptLines);
        }, { store: owningStore });

        await runInTestRequestScope(() =>
        {
            keptLines.length = 0;
        });

        expect(await runInTestRequestScope(() => order.getLines().length, { store: owningStore })).toBe(1);
    });

    test("a shared default stored on a row and edited through the row stays as it was for every later request", async () => {
        bindDatabase();
        const sharedDefault = { colour: "DEFAULT", labels: [] as string[] };

        await runInTestRequestScope(async () =>
        {
            const row = await documentRepository.findOrFail(1);

            row.settings = sharedDefault;
            row.settings.colour = "EDITED-THROUGH-THE-ROW";
            row.settings.labels.push("EDITED-THROUGH-THE-ROW");
        });

        expect(sharedDefault).toEqual({ colour: "DEFAULT", labels: [] });
    });

    test("another request's row, or a document read off one, is refused on its way into a row of this request, and nothing is stored", async () => {
        bindDatabase();
        const owned = await objectsOwnedByOneRequest(new RequestScopedInstanceStore(), false);

        const outcome = await runInTestRequestScope(async () =>
        {
            const row = await documentRepository.with(documentRepository.relations.author).findOrFail(1);
            // A loaded relation is read-only by type, so the way in is an untyped one.
            const intoRelation = FailureCapture.thrown(() => Reflect.set(row, "author", owned["a relation's row"]), RequestOwnedObjectError);
            const intoDocument = FailureCapture.thrown(() =>
            {
                row.settings = owned["a jsonb document"] as typeof row.settings;
            }, RequestOwnedObjectError);

            return { reasons: [intoRelation.reason, intoDocument.reason], settings: JSON.stringify(row.settings), authorName: row.author.name };
        });

        expect(outcome).toEqual({
            reasons: ["other-request", "other-request"],
            settings: JSON.stringify({ colour: "SECRET-COLOUR", labels: ["SECRET-LABEL"] }),
            authorName: "SECRET-AUTHOR",
        });
    });
});

describe("make() takes no value another request holds", () => {
    test("make() refuses another request's document, and a document holding another request's row, and no INSERT is sent", async () => {
        const database = bindDatabase();
        const owned = await objectsOwnedByOneRequest(new RequestScopedInstanceStore(), false);

        const reasons = await runInTestRequestScope(() => [
            FailureCapture.thrown(
                () => documentRepository.make({ title: "Made", authorId: 7, settings: owned["a jsonb document"] as never, tags: [], payload: new Uint8Array([1]) }),
                RequestOwnedObjectError
            ).reason,
            FailureCapture.thrown(
                () => documentRepository.make({
                    title: "Made",
                    authorId: 7,
                    settings: { colour: "x", labels: [owned["a relation's row"]] } as never,
                    tags: [],
                    payload: new Uint8Array([1]),
                }),
                RequestOwnedObjectError
            ).reason,
        ]);

        expect(reasons).toEqual(["other-request", "other-request"]);
        expect(database.statements().filter((statement) => statement.text.startsWith('insert into "documents"'))).toEqual([]);
    });
});

describe("an entity's Map and Set, and its Date", () => {
    /** Every operation a Map or a Set offers, each run on the collection an entity of another request holds. */
    const COLLECTION_OPERATIONS: Readonly<Record<string, (team: Team) => unknown>> = {
        "Set add()": (team) => team.getMembers().add("SNEAKED"),
        "Set has()": (team) => team.getMembers().has("SECRET-MEMBER"),
        "Set delete()": (team) => team.getMembers().delete("SECRET-MEMBER"),
        "Set clear()": (team) => team.getMembers().clear(),
        "Set size": (team) => team.getMembers().size,
        "Set spread": (team) => [...team.getMembers()],
        "Set forEach()": (team) => team.getMembers().forEach(() => undefined),
        "Set union()": (team) => team.getMembers().union(new Set(["other"])),
        "Map get()": (team) => team.getRoles().get("SECRET-ROLE"),
        "Map set()": (team) => team.getRoles().set("SNEAKED", { since: "now" }),
        "Map has()": (team) => team.getRoles().has("SECRET-ROLE"),
        "Map delete()": (team) => team.getRoles().delete("SECRET-ROLE"),
        "Map size": (team) => team.getRoles().size,
        "Map entries()": (team) => [...team.getRoles().entries()],
        "Map forEach()": (team) => team.getRoles().forEach(() => undefined),
    };

    test.each(Object.entries(COLLECTION_OPERATIONS))("%s is refused from another request, and once the request has ended, and the entity's collections stay as they were", async (_operation, operate) => {
        bindDatabase();
        const owningStore = new RequestScopedInstanceStore();
        const team = await runInTestRequestScope(() => secretTeam(), { store: owningStore });

        const fromAnotherRequest = await runInTestRequestScope(() => FailureCapture.thrown(() => operate(team), RequestOwnedObjectError));
        const asHeld = await runInTestRequestScope(() => [[...team.getMembers()], [...team.getRoles().keys()]], { store: owningStore });

        owningStore.dispose({ outcome: "completed" });

        const afterTheRequestEnded = FailureCapture.thrown(() => operate(team), RequestOwnedObjectError);

        expect([fromAnotherRequest.reason, afterTheRequestEnded.reason]).toEqual(["other-request", "request-ended"]);
        expect(asHeld).toEqual([["SECRET-MEMBER"], ["SECRET-ROLE"]]);
    });

    test("a method or an iterator taken from a collection while its request ran is refused when used from another request", async () => {
        bindDatabase();
        const owningStore = new RequestScopedInstanceStore();
        const taken = await runInTestRequestScope(() =>
        {
            const team = secretTeam();

            return {
                add: team.getMembers().add,
                get: team.getRoles().get,
                set: team.getRoles().set,
                forEach: team.getRoles().forEach,
                entries: team.getRoles().entries,
                keys: team.getMembers().keys,
                iterator: team.getRoles().values(),
            };
        }, { store: owningStore });

        const refusals = await runInTestRequestScope(() => [
            FailureCapture.thrown(() => taken.add("SNEAKED"), RequestOwnedObjectError).reason,
            FailureCapture.thrown(() => taken.get("SECRET-ROLE"), RequestOwnedObjectError).reason,
            FailureCapture.thrown(() => taken.set("SNEAKED", { since: "now" }), RequestOwnedObjectError).reason,
            FailureCapture.thrown(() => taken.forEach(() => undefined), RequestOwnedObjectError).reason,
            FailureCapture.thrown(() => taken.entries(), RequestOwnedObjectError).reason,
            FailureCapture.thrown(() => taken.keys(), RequestOwnedObjectError).reason,
            FailureCapture.thrown(() => taken.iterator.next(), RequestOwnedObjectError).reason,
        ]);

        expect(refusals).toEqual(["other-request", "other-request", "other-request", "other-request", "other-request", "other-request", "other-request"]);
    });

    test("inside their request they work as a Map and a Set do", async () => {
        bindDatabase();

        await runInTestRequestScope(() =>
        {
            const team = secretTeam();
            const members = team.getMembers();
            const roles = team.getRoles();
            const visited: unknown[] = [];

            expect([members instanceof Set, roles instanceof Map, Object.prototype.toString.call(roles)]).toEqual([true, true, "[object Map]"]);
            expect([members.constructor, roles.constructor]).toEqual([Set, Map]);
            expect(members).toBe(team.getMembers());
            expect(members.add("ben")).toBe(members);
            expect(roles.set("dev", { since: "2021" })).toBe(roles);
            expect([members.size, roles.size, members.has("ben"), roles.has("dev")]).toEqual([2, 2, true, true]);
            expect([...members]).toEqual(["SECRET-MEMBER", "ben"]);
            expect(Array.from(roles.keys())).toEqual(["SECRET-ROLE", "dev"]);
            expect([...new Set(members)]).toEqual(["SECRET-MEMBER", "ben"]);
            expect([...members.union(new Set(["cal"]))]).toEqual(["SECRET-MEMBER", "ben", "cal"]);

            members.forEach((member, sameMember, collection) =>
            {
                visited.push([member, sameMember, collection === members]);
            });

            expect(visited).toEqual([["SECRET-MEMBER", "SECRET-MEMBER", true], ["ben", "ben", true]]);
            expect(inspect(roles)).toContain("SECRET-ROLE");
            expect(members.delete("ben")).toBe(true);
            expect([...team.getMembers()]).toEqual(["SECRET-MEMBER"]);
        });
    });

    test("a value read out of an entity's Map is owned like any value read off it, so an edit made in place reaches the entity, and a value put in is a copy", async () => {
        bindDatabase();

        await runInTestRequestScope(() =>
        {
            const team = secretTeam();
            const lead = team.getRoles().get("SECRET-ROLE") as { since: string };
            const given = { since: "2021" };

            const [[, byEntries]] = [...team.getRoles().entries()] as [[string, object]];
            const [byValues] = [...team.getRoles().values()];
            const byForEach: unknown[] = [];

            team.getRoles().forEach((role) =>
            {
                byForEach.push(role);
            });

            lead.since = "EDITED-IN-PLACE";
            team.getRoles().set("dev", given);
            given.since = "EDITED-AFTER";

            expect(team.getRoles().get("SECRET-ROLE")).toEqual({ since: "EDITED-IN-PLACE" });
            expect(team.getRoles().get("dev")).toEqual({ since: "2021" });
            expect([lead, byEntries, byValues, byForEach[0]].map((role) => RequestOwnedObjectMarker.marks(role))).toEqual([true, true, true, true]);
        });
    });

    test("a Map's keys and a Set's members come back as they were given, so the collection still finds each one", async () => {
        bindDatabase();

        await runInTestRequestScope(() =>
        {
            const memberObject = { name: "ann" };
            const keyObject = { role: "lead" };
            const members = Team.form(new Set(), new Map(), new Date(0)).getMembers() as unknown as Set<object>;
            const roles = Team.form(new Set(), new Map(), new Date(0)).getRoles() as unknown as Map<object, { since: string }>;

            members.add(memberObject);
            roles.set(keyObject, { since: "2020" });

            const [memberRead] = [...members];
            const [keyRead] = [...roles.keys()];
            const [[keyByEntries]] = [...roles.entries()];

            expect([memberRead, keyRead, keyByEntries]).toEqual([memberObject, keyObject, keyObject]);
            expect([memberRead === memberObject, keyRead === keyObject, keyByEntries === keyObject]).toEqual([true, true, true]);
            expect([members.has(memberObject), roles.get(keyObject)?.since]).toEqual([true, "2020"]);
        });
    });

    test("a Set and a Map given to an entity's constructor are copies, so another request changing the caller's collections leaves the entity as it was", async () => {
        bindDatabase();
        const owningStore = new RequestScopedInstanceStore();
        // What the caller keeps, where another request reaches it.
        const kept = { members: new Set(["ann"]), roles: new Map([["lead", { since: "2020" }]]) };

        const team = await runInTestRequestScope(() => Team.form(kept.members, kept.roles, new Date(0)), { store: owningStore });

        await runInTestRequestScope(() =>
        {
            kept.members.add("WRITTEN-BY-ANOTHER-REQUEST");
            kept.roles.set("WRITTEN-BY-ANOTHER-REQUEST", { since: "now" });
            (kept.roles.get("lead") as { since: string }).since = "WRITTEN-BY-ANOTHER-REQUEST";
        });

        const asHeld = await runInTestRequestScope(() => JSON.stringify([[...team.getMembers()], [...team.getRoles()]]), { store: owningStore });

        expect(asHeld).toBe(JSON.stringify([["ann"], [["lead", { since: "2020" }]]]));
    });

    test("copyOf() copies a DTO holding an entity's Map, Set and Date into plain ones, usable and changeable once the request has ended", async () => {
        bindDatabase();

        const copied = await runInEndingTestRequestScope(() =>
        {
            const team = secretTeam();

            return copyOf({ members: team.getMembers(), roles: team.getRoles(), formedOn: team.getFormedOn() });
        });

        expect([...copied.members]).toEqual(["SECRET-MEMBER"]);
        expect(copied.roles.get("SECRET-ROLE")).toEqual({ since: "SECRET-SINCE" });
        expect(copied.formedOn.getUTCFullYear()).toBe(1999);
        expect([RequestOwnedObjectMarker.marks(copied.members), RequestOwnedObjectMarker.marks(copied.roles)]).toEqual([false, false]);

        copied.formedOn.setUTCFullYear(2000);

        expect([copied.formedOn.getUTCFullYear(), Object.getOwnPropertyNames(copied.formedOn)]).toEqual([2000, []]);
    });

    test("an entity's Map and Set are logged as copies of their entries taken at the call, so the record formats once the request has ended", async () => {
        bindDatabase();
        const { transport, restore } = installCapturingLogger();

        try
        {
            await runInEndingTestRequestScope(() =>
            {
                const team = secretTeam();

                log().channel("Application").info("team read", { members: team.getMembers(), roles: team.getRoles() });
            });
            await flushTestLogger();

            const record = transport.records().find((candidate) => candidate.message === "team read");
            const context = record?.context as { readonly members: Set<string>; readonly roles: Map<string, unknown> };

            expect([...context.members]).toEqual(["SECRET-MEMBER"]);
            expect([...context.roles.entries()]).toEqual([["SECRET-ROLE", { since: "SECRET-SINCE" }]]);
            expect([RequestOwnedObjectMarker.marks(context.members), RequestOwnedObjectMarker.marks(context.roles)]).toEqual([false, false]);
        }
        finally
        {
            restore();
        }
    });

    test("a Date an entity holds edits in place in its request, as a plain Date does: a date read twice is the same date, and a setter called on it sets the entity's date", async () => {
        bindDatabase();

        const outcome = await runInTestRequestScope(() =>
        {
            const team = secretTeam();
            const formedOn = team.getFormedOn();

            formedOn.setUTCDate(15);
            formedOn.setUTCMonth(5);
            team.getFormedOn().setUTCHours(9, 30);

            return [formedOn.toISOString(), team.getFormedOn().toISOString(), team.getFormedOn() === formedOn];
        });

        expect(outcome).toEqual(["1999-06-15T09:30:00.000Z", "1999-06-15T09:30:00.000Z", true]);
    });

    test("a setter called through Date.prototype on a date read off an entity changes that date alone, and the next read sets it back to the entity's date", async () => {
        bindDatabase();

        const outcome = await runInTestRequestScope(() =>
        {
            const team = secretTeam();
            const formedOn = team.getFormedOn();

            Date.prototype.setUTCFullYear.call(formedOn, 2050);

            const yearBeforeTheNextRead = formedOn.getUTCFullYear();
            const readAgain = team.getFormedOn();

            return [yearBeforeTheNextRead, readAgain === formedOn, readAgain.getUTCFullYear(), copyOf({ formedOn: readAgain }).formedOn.getUTCFullYear()];
        });

        expect(outcome).toEqual([2050, true, 1999, 1999]);
    });

    test("an edit through a date read off an entity is refused, naming the entity, from another request, from code no request runs and once the request has ended, and the entity's date stays as it was", async () => {
        bindDatabase();
        const owningStore = new RequestScopedInstanceStore();
        const [team, formedOn] = await runInTestRequestScope(() =>
        {
            const built = secretTeam();

            return [built, built.getFormedOn()] as const;
        }, { store: owningStore });

        const fromAnotherRequest = await runInTestRequestScope(() => FailureCapture.thrown(() => formedOn.setUTCFullYear(2050), RequestOwnedObjectError));
        const outsideAnyRequest = FailureCapture.thrown(() => formedOn.setTime(0), RequestOwnedObjectError);
        const heldYear = await runInTestRequestScope(() => team.getFormedOn().getUTCFullYear(), { store: owningStore });

        owningStore.dispose({ outcome: "completed" });

        const afterTheRequestEnded = FailureCapture.thrown(() => formedOn.setUTCFullYear(2070), RequestOwnedObjectError);

        expect([fromAnotherRequest.reason, outsideAnyRequest.reason, afterTheRequestEnded.reason]).toEqual(["other-request", "outside-request", "request-ended"]);
        expect([fromAnotherRequest.entityName, afterTheRequestEnded.entityName]).toEqual(["Team", "Team"]);
        // The date read off the entity is a copy, so it still reads anywhere.
        expect([heldYear, formedOn.getUTCFullYear()]).toEqual([1999, 1999]);
    });

    test("a date read off an entity is a real Date, to the millisecond, so new Date(), structuredClone(), util.types.isDate() and test matchers take it as one", async () => {
        bindDatabase();
        const formedAt = Date.UTC(1999, 11, 31, 23, 59, 59, 999);

        await runInTestRequestScope(() =>
        {
            const formedOn = Team.form(new Set(), new Map(), new Date(formedAt)).getFormedOn();

            expect([new Date(formedOn).getTime(), structuredClone(formedOn).getTime(), formedOn.valueOf()]).toEqual([formedAt, formedAt, formedAt]);
            expect([types.isDate(formedOn), Object.prototype.toString.call(formedOn), Object.getPrototypeOf(formedOn) === Date.prototype]).toEqual([true, "[object Date]", true]);
            expect(formedOn).toEqual(new Date(formedAt));
        });
    });

    test("a Date given to an entity is stored as a copy, and so is a date read off it and given back, so a later edit to either changes nothing the entity holds", async () => {
        bindDatabase();

        const heldYear = await runInTestRequestScope(() =>
        {
            const team = secretTeam();
            const given = new Date(Date.UTC(2001, 0, 1));

            team.refound(given);
            given.setUTCFullYear(2070);

            const readBack = team.getFormedOn();

            team.refound(readBack);
            readBack.setUTCFullYear(2080);

            return team.getFormedOn().getUTCFullYear();
        });

        expect(heldYear).toBe(2001);
    });

    test("a date kept once its request has ended does not keep the entity it was read off alive", async () => {
        bindDatabase();
        // Held to the end of the case, as a cache would hold them, so an
        // entity can go only if the date read off it lets go of it. The
        // requests repeat, and the last is not asked about, since the
        // runtime may still hold what the most recent work touched.
        const keptDates: Date[] = [];

        const stillHeld = await GarbageCollectionProbe.earlierRunsStillHeld(async () => await runInEndingTestRequestScope(() =>
        {
            const team = secretTeam();

            keptDates.push(team.getFormedOn());

            return new WeakRef(team);
        }));

        expect(stillHeld).toEqual([]);
        // Read after the probe, so every collection ran with the dates held.
        expect(keptDates.map((formedOn) => formedOn.getUTCFullYear())).toEqual([1999, 1999, 1999, 1999, 1999]);
    }, 15_000);
});
