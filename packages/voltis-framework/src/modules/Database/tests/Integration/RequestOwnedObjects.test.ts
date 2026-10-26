import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { CrossRequestEntityError } from "@voltis/modules/Database/Errors/CrossRequestEntityError";
import { RequestOwnedObjectError } from "@voltis/modules/Database/Errors/RequestOwnedObjectError";
import { belongsTo } from "@voltis/modules/Database/Orm/Helpers/belongsTo";
import { ownsMany } from "@voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "@voltis/modules/Database/Orm/Helpers/parts";
import { relations } from "@voltis/modules/Database/Orm/Helpers/relations";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { RequestOwnedObjectMarker } from "@voltis/modules/Database/Orm/UnitOfWork/RequestOwnedObjectMarker";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Entity } from "@voltis/modules/Domain/Entity";
import { Identity } from "@voltis/modules/Domain/Identity";
import { ValueObject } from "@voltis/modules/Domain/ValueObject";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { flushTestLogger, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInEndingTestRequestScope, runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * Every object the ORM hands out belongs to the request that made it —
 * a row or an entity a repository loaded, a row a relation or a part
 * loaded, a row from `make()`, a row an upsert handed back, an entity
 * constructed inside the request — and is usable only there. A read or
 * a write from another request's scope, or after its own has ended, is
 * refused at the property with `RequestOwnedObjectError`, before any
 * value leaves the object, so what one request put in a singleton or a
 * cache yields nothing to another request. In its own request the
 * object is the plain object it stands for: it is read, written,
 * compared, serialised, copied by spread, tracked and committed as one.
 * What a later request needs from it is copied out while its request
 * runs. Outside any request scope, while the owning request still
 * runs, the object answers as it does in its own request: there is no
 * other request there to leak to, and the object still dies with its
 * own.
 */

const authors = table("authors", { id: idPrimaryKey(), name: text() });
const posts = table("posts", {
    id: idPrimaryKey(),
    title: text().unique(),
    authorId: foreignId((): ReferencedColumn => authors.id),
});
const orders = table("orders", { id: idPrimaryKey(), reference: text() });
const orderLines = table("order_lines", { id: idPrimaryKey(), orderId: foreignId((): ReferencedColumn => orders.id), sku: text() });

class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, { author: belongsTo(authors, posts.authorId) });
}

class Sku extends ValueObject<string>
{
    public static of(value: string): Sku
    {
        return new Sku(value);
    }
}

class OrderLine extends Entity<number>
{
    private readonly sku: Sku;

    private constructor(identity: Identity<number>, sku: Sku)
    {
        super(identity);
        this.sku = sku;
    }

    public static reconstitute(id: number, sku: string): OrderLine
    {
        return new OrderLine(Identity.of(id), Sku.of(sku));
    }

    public getSku(): Sku
    {
        return this.sku;
    }
}

class Order extends AggregateRoot<number>
{
    private reference: string;
    private readonly lines: OrderLine[];

    private constructor(identity: Identity<number>, reference: string, lines: OrderLine[])
    {
        super(identity);
        this.reference = reference;
        this.lines = lines;
    }

    public static draft(reference: string): Order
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

    public rename(reference: string): void
    {
        this.reference = reference;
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
            toRow: (line) => ({ sku: line.getSku().getValue() }),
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

/** An entity keeping a JavaScript private field, installed on whatever object its constructor goes on with. */
class SealedNote extends Entity<number>
{
    #body: string;

    private constructor(identity: Identity<number>, body: string)
    {
        super(identity);
        this.#body = body;
    }

    public static reconstitute(id: number, body: string): SealedNote
    {
        return new SealedNote(Identity.of(id), body);
    }

    public getBody(): string
    {
        return this.#body;
    }
}

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

/** A fake database holding one post with its author, and one order with one line, logging to a capture. */
function bindBlog(): { readonly database: FakeOrmDatabase; readonly transport: CapturingTransport }
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    const database = FakeOrmDatabase.bind()
        .hold("authors", [{ id: 7, name: "Ada" }])
        .hold("posts", [{ id: 1, title: "First", author_id: 7 }])
        .hold("orders", [{ id: 1, reference: "ORD-1" }])
        .hold("order_lines", [{ id: 11, order_id: 1, sku: "SKU-1" }]);

    boundDatabases.push(database);

    return { database, transport };
}

/** Every way application code reaches into an object, each refused the same way outside the object's request. */
const PROPERTY_ACCESSES: Record<string, (row: Record<string, unknown>) => unknown> = {
    "a read": (row) => row.title,
    "a write": (row) => { row.title = "changed"; },
    "a delete": (row) => { delete row.title; },
    "an `in` check": (row) => "title" in row,
    "Object.keys()": (row) => Object.keys(row),
    "JSON.stringify()": (row) => JSON.stringify(row),
    "a spread copy": (row) => ({ ...row }),
    "Object.getOwnPropertyDescriptor()": (row) => Object.getOwnPropertyDescriptor(row, "title"),
    "Object.defineProperty()": (row) => Object.defineProperty(row, "title", { value: "defined" }),
};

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

describe("a request-owned object from another request's scope", () => {
    test.each(Object.entries(PROPERTY_ACCESSES))("%s of a row another request loaded is refused with RequestOwnedObjectError (other-request), naming the table and no value", async (_access, access) => {
        bindBlog();
        const repository = new PostRepository();
        const loadedElsewhere = await runInTestRequestScope(async () => await repository.findOrFail(1));

        const refusal = await runInTestRequestScope(async () => FailureCapture.thrown(() => access(loadedElsewhere as unknown as Record<string, unknown>), RequestOwnedObjectError));

        expect(refusal.reason).toBe("other-request");
        expect(refusal.tableName).toBe("posts");
        expect(refusal.entityName).toBeNull();
        expect(refusal.message).toContain("a row of table 'posts' belongs to the request that loaded it, and this is another request");
        expect(refusal.message).not.toContain("First");
    });

    test("an entity another request loaded is refused naming its class and table, and its parts are refused as their own objects", async () => {
        bindBlog();
        const repository = new OrderRepository();
        const loadedElsewhere = await runInTestRequestScope(async () => await repository.findOrFail(1));
        const lineLoadedElsewhere = loadedElsewhere.getLines()[0];

        await runInTestRequestScope(async () =>
        {
            const orderRefusal = FailureCapture.thrown(() => loadedElsewhere.getReference(), RequestOwnedObjectError);
            const lineRefusal = FailureCapture.thrown(() => lineLoadedElsewhere?.getSku(), RequestOwnedObjectError);

            expect([orderRefusal.reason, orderRefusal.tableName, orderRefusal.entityName]).toEqual(["other-request", "orders", "Order"]);
            expect([lineRefusal.reason, lineRefusal.tableName, lineRefusal.entityName]).toEqual(["other-request", "order_lines", "OrderLine"]);
        });
    });

    test("a row a relation loaded belongs to the request as the row it hangs from does", async () => {
        bindBlog();
        const repository = new PostRepository();
        const post = await runInTestRequestScope(async () => await repository.with(repository.relations.author).findOrFail(1));

        await runInTestRequestScope(async () =>
        {
            // The relation property is the post's own, so reaching the
            // author through it is refused at the post.
            expect(FailureCapture.thrown(() => post.author, RequestOwnedObjectError).tableName).toBe("posts");
        });

        const author = post.author;

        await runInTestRequestScope(async () =>
        {
            expect(FailureCapture.thrown(() => author.name, RequestOwnedObjectError).tableName).toBe("authors");
        });
    });

    test("a row from make() belongs to the request that made it, before any commit", async () => {
        bindBlog();
        const repository = new PostRepository();
        const madeElsewhere = await runInTestRequestScope(async () => repository.make({ title: "drafted", authorId: 7 }));

        await runInTestRequestScope(async () =>
        {
            const refusal = FailureCapture.thrown(() => madeElsewhere.title, RequestOwnedObjectError);

            expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["other-request", null, null]);
            expect(refusal.message).toContain("an object belongs to the request that loaded it");
        });
    });

    test("an entity constructed in a request belongs to it before it is ever staged, and names its class", async () => {
        bindBlog();
        const draftedElsewhere = await runInTestRequestScope(async () => Order.draft("ORD-9"));

        await runInTestRequestScope(async () =>
        {
            const refusal = FailureCapture.thrown(() => draftedElsewhere.getReference(), RequestOwnedObjectError);

            expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["other-request", null, "Order"]);
            expect(refusal.message).toContain("an entity of class 'Order' belongs to the request that loaded it");
        });
    });

    test("a row an upsert handed back belongs to the request that ran it", async () => {
        bindBlog();
        const repository = new PostRepository();
        const upsertedElsewhere = await runInTestRequestScope(async () => await repository.firstOrCreate({ title: "upserted" }, { authorId: 7 }));

        await runInTestRequestScope(async () =>
        {
            expect(FailureCapture.thrown(() => upsertedElsewhere.title, RequestOwnedObjectError).reason).toBe("other-request");
        });
    });

    test("the ORM's own refusal comes first: staging another request's object is CrossRequestEntityError, with nothing sent", async () => {
        const { database } = bindBlog();
        const repository = new PostRepository();
        const loadedElsewhere = await runInTestRequestScope(async () => await repository.findOrFail(1));
        const statementCountBefore = database.statements().length;

        await runInTestRequestScope(async () =>
        {
            expect(FailureCapture.thrown(() => repository.stage(loadedElsewhere), CrossRequestEntityError).tableName).toBe("posts");
            await expect(repository.load(loadedElsewhere, repository.relations.author)).rejects.toBeInstanceOf(CrossRequestEntityError);
        });

        expect(database.statements().length).toBe(statementCountBefore);
    });

    test("a command called in-process has a scope of its own: the caller's objects are refused there, and its own are refused in the caller's", async () => {
        bindBlog();
        const repository = new PostRepository();
        const callerStore = new RequestScopedInstanceStore();

        await runInTestRequestScope(async () =>
        {
            const callersPost = await repository.findOrFail(1);
            const callerFrame = { requestScopedInstanceStore: callerStore, channel: "test" as const, channelContext: {}, parentFrame: null };

            const commandsPost = await runInTestRequestScope(async () =>
            {
                expect(FailureCapture.thrown(() => callersPost.title, RequestOwnedObjectError).reason).toBe("other-request");

                return await repository.findOrFail(1);
            }, { parentFrame: callerFrame });

            expect(FailureCapture.thrown(() => commandsPost.title, RequestOwnedObjectError).reason).toBe("other-request");
            expect(callersPost.title).toBe("First");
        }, { store: callerStore });
    });
});

describe("a request-owned object once its request has ended", () => {
    test.each(Object.entries(PROPERTY_ACCESSES))("%s of a row whose request ended is refused with RequestOwnedObjectError (request-ended), from any frame or none", async (_access, access) => {
        bindBlog();
        const repository = new PostRepository();
        const loadedInEndedRequest = await runInEndingTestRequestScope(async () => await repository.findOrFail(1));

        const frameless = FailureCapture.thrown(() => access(loadedInEndedRequest as unknown as Record<string, unknown>), RequestOwnedObjectError);
        const framed = await runInTestRequestScope(async () => FailureCapture.thrown(() => access(loadedInEndedRequest as unknown as Record<string, unknown>), RequestOwnedObjectError));

        expect([frameless.reason, framed.reason]).toEqual(["request-ended", "request-ended"]);
        expect(frameless.message).toContain("a row of table 'posts' belongs to a request that has ended");
    });

    test("a timer that outlives its request meets the refusal in the request's own, ended, frame", async () => {
        bindBlog();
        const repository = new PostRepository();
        let settleLateRead: (lateRead: unknown) => void = () => undefined;
        const lateRead = new Promise<unknown>((resolve) =>
        {
            settleLateRead = resolve;
        });

        await runInEndingTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);

            // Fires after the scope ends, still in this request's frame,
            // since the work returns without waiting for it.
            setTimeout(() => settleLateRead(FailureCapture.thrown(() => post.title, RequestOwnedObjectError)), 10);
        });

        expect((await lateRead as RequestOwnedObjectError).reason).toBe("request-ended");
    });

    test("an entity constructed in a request, and the parts of a loaded aggregate, are refused once the request ended", async () => {
        bindBlog();
        const repository = new OrderRepository();
        const { drafted, loaded } = await runInEndingTestRequestScope(async () => ({ drafted: Order.draft("ORD-9"), loaded: await repository.findOrFail(1) }));

        expect(FailureCapture.thrown(() => drafted.getReference(), RequestOwnedObjectError).reason).toBe("request-ended");
        expect(FailureCapture.thrown(() => loaded.getLines(), RequestOwnedObjectError).reason).toBe("request-ended");
    });

    test("a promise settled with an owned object after its request ended settles: `then` is answered, and the first value read is refused", async () => {
        bindBlog();
        const repository = new PostRepository();

        // runInEndingTestRequestScope disposes the store before its own
        // promise resolves with the row, so the resolution reads `then`
        // on an object whose request has ended.
        const loadedInEndedRequest = await runInEndingTestRequestScope(async () => await repository.findOrFail(1));

        expect((loadedInEndedRequest as { then?: unknown }).then).toBeUndefined();
        expect(FailureCapture.thrown(() => loadedInEndedRequest.title, RequestOwnedObjectError).reason).toBe("request-ended");
    });

    test("the request-end report reads the request's objects whatever frame disposes the store, since nothing else runs while it does", async () => {
        const { transport } = bindBlog();
        const repository = new PostRepository();
        const store = new RequestScopedInstanceStore();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);

            post.title = "changed but never staged";
        }, { store: store });

        // Disposed from inside another request's frame.
        await runInTestRequestScope(async () =>
        {
            store.dispose({ outcome: "completed" });
        });
        await flushTestLogger();

        const changedWarnings = transport.records().filter((record) => record.level === LogLevel.WARN && record.message.includes("changed but never staged"));

        expect(changedWarnings).toHaveLength(1);
        expect(changedWarnings[0]?.context).toEqual({ changedObjectCount: 1, changedObjectsByTable: { posts: 1 } });
    });
});

describe("a request-owned object in its own request", () => {
    test("is the row it stands for: read, written, compared, serialised, copied, and the same object on every read", async () => {
        const { database } = bindBlog();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);

            expect(post.title).toBe("First");
            expect(JSON.parse(JSON.stringify(post))).toEqual({ id: 1, title: "First", authorId: 7 });
            expect({ ...post }).toEqual({ id: 1, title: "First", authorId: 7 });
            expect(await repository.findOrFail(1)).toBe(post);
            expect(RequestOwnedObjectMarker.marks(post)).toBe(true);
            expect(RequestOwnedObjectMarker.marks({ ...post })).toBe(false);

            post.title = "Second";
            repository.stage(post);
            await database.engine.commit();
        });

        expect(database.writeStatements()).toHaveLength(1);
        expect(database.writeStatements()[0]).toContain('update "posts"');
    });

    test("an entity is itself: its methods run, it is an instance of its class, and its class is read from its prototype from any frame", async () => {
        bindBlog();
        const repository = new OrderRepository();
        const order = await runInTestRequestScope(async () =>
        {
            const loaded = await repository.findOrFail(1);

            loaded.rename("ORD-1-renamed");

            expect(loaded.getReference()).toBe("ORD-1-renamed");
            expect(loaded.getLines()[0]?.getSku().getValue()).toBe("SKU-1");
            expect(loaded).toBeInstanceOf(Order);
            expect(loaded.equals(await repository.findOrFail(1))).toBe(true);

            return loaded;
        });

        await runInTestRequestScope(async () =>
        {
            expect(order).toBeInstanceOf(Order);
            expect(Object.getPrototypeOf(order)).toBe(Order.prototype);
        });
    });

    test("a copy made in the owning request is a plain value, usable in any request, which is how data is handed on", async () => {
        bindBlog();
        const repository = new PostRepository();
        const copy = await runInTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);

            return { id: post.id, title: post.title };
        });

        await runInTestRequestScope(async () =>
        {
            expect(copy).toEqual({ id: 1, title: "First" });
        });
    });

    test("structuredClone() refuses the object, as it refuses any proxy; spread is the copy", async () => {
        bindBlog();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);

            expect(() => structuredClone(post)).toThrow();
            expect(structuredClone({ ...post })).toEqual({ id: 1, title: "First", authorId: 7 });
        });
    });

    test("a value object stays a plain value, and an object made outside any request stays plain", async () => {
        bindBlog();
        const sku = await runInTestRequestScope(async () => Sku.of("SKU-9"));
        const draftedOutside = Order.draft("ORD-outside");

        await runInTestRequestScope(async () =>
        {
            expect(sku.getValue()).toBe("SKU-9");
            expect(draftedOutside.getReference()).toBe("ORD-outside");
            expect(RequestOwnedObjectMarker.marks(sku)).toBe(false);
            expect(RequestOwnedObjectMarker.marks(draftedOutside)).toBe(false);
        });
    });

    test("an entity keeping a JavaScript private field is request-owned like any other: the field is installed on the request's own object, so its methods run there and are refused elsewhere", async () => {
        bindBlog();
        const sealed = await runInTestRequestScope(async () =>
        {
            const constructed = SealedNote.reconstitute(1, "sealed");

            expect(constructed.getBody()).toBe("sealed");
            expect(RequestOwnedObjectMarker.marks(constructed)).toBe(true);

            return constructed;
        });

        await runInTestRequestScope(async () =>
        {
            expect(FailureCapture.thrown(() => sealed.getBody(), RequestOwnedObjectError).entityName).toBe("SealedNote");
        });
    });
});

describe("a request-owned object outside any request scope", () => {
    test("answers while its request lives — there is no other request there to leak to — and refuses once it has ended", async () => {
        bindBlog();
        const repository = new PostRepository();
        const stillOwned = await runInTestRequestScope(async () => await repository.findOrFail(1));
        const ended = await runInEndingTestRequestScope(async () => await repository.findOrFail(1));

        expect(stillOwned.title).toBe("First");
        expect(FailureCapture.thrown(() => ended.title, RequestOwnedObjectError).reason).toBe("request-ended");
    });
});

describe("logging a request-owned object", () => {
    test("the record carries a copy taken at the call, so formatting it after the request ended reads nothing from the object", async () => {
        const { transport } = bindBlog();
        const repository = new PostRepository();

        await runInEndingTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);

            log().channel("Application").info("post read", { post: post, nested: { post: post } });
        });
        await flushTestLogger();

        const record = transport.records().find((candidate) => candidate.message === "post read");

        expect(record?.context).toEqual({ post: { id: 1, title: "First", authorId: 7 }, nested: { post: { id: 1, title: "First", authorId: 7 } } });
        expect(RequestOwnedObjectMarker.marks((record?.context as { post: unknown }).post)).toBe(false);
    });

    test("an entity is copied the same way, by its own fields, since the marker and not its plain shape tells the capture to copy it", async () => {
        const { transport } = bindBlog();
        const repository = new OrderRepository();

        await runInEndingTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(1);

            log().channel("Application").info("order read", { order: order });
        });
        await flushTestLogger();

        const record = transport.records().find((candidate) => candidate.message === "order read");
        const capturedOrder = (record?.context as { order: Record<string, unknown> }).order;

        expect(RequestOwnedObjectMarker.marks(capturedOrder)).toBe(false);
        expect(capturedOrder.reference).toBe("ORD-1");
        expect((capturedOrder.lines as Record<string, unknown>[]).map((line) => RequestOwnedObjectMarker.marks(line))).toEqual([false]);
        expect(JSON.stringify(capturedOrder)).toContain('"reference":"ORD-1"');
    });
});
