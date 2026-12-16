import { inspect } from "node:util";

import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { CrossRequestEntityError } from "#voltis/modules/Database/Errors/CrossRequestEntityError";
import { RequestOwnedObjectError } from "#voltis/modules/Database/Errors/RequestOwnedObjectError";
import { UntrackedRowError } from "#voltis/modules/Database/Errors/UntrackedRowError";
import { belongsTo } from "#voltis/modules/Database/Orm/Helpers/belongsTo";
import { ownsMany } from "#voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "#voltis/modules/Database/Orm/Helpers/parts";
import { relations } from "#voltis/modules/Database/Orm/Helpers/relations";
import { AggregateRepository } from "#voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { RequestOwnedObjectMarker } from "#voltis/modules/Database/Orm/UnitOfWork/RequestOwnedObjectMarker";
import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { AggregateRoot } from "#voltis/modules/Domain/AggregateRoot";
import { Entity } from "#voltis/modules/Domain/Entity";
import { Identity } from "#voltis/modules/Domain/Identity";
import { ValueObject } from "#voltis/modules/Domain/ValueObject";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { flushTestLogger, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInEndingTestRequestScope, runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { Result } from "#voltis/modules/Utilities/Result/Result";
import type { InferInsert } from "#voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "#voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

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
 * runs. Code no request runs is refused as well, since it could carry
 * the object's values anywhere; work the owning request runs outside
 * its frame through `runOutside()` is still that request's. A request
 * is a frame and the frames opened inside it, so a command called
 * in-process shares its caller's objects, while `runInScope()` opens a
 * request of its own.
 */

const authors = table("authors", { id: idPrimaryKey(), name: text() });
const posts = table("posts", {
    id: idPrimaryKey(),
    title: text().unique(),
    authorId: foreignId((): ReferencedColumn => authors.id),
});
const orders = table("orders", { id: idPrimaryKey(), reference: text() });
const orderLines = table("order_lines", { id: idPrimaryKey(), orderId: foreignId((): ReferencedColumn => orders.id), sku: text() });
// A column named `then`, the one property a promise reads off an object it settles with.
const signals = table("signals", { id: idPrimaryKey(), then: text(), label: text() });

class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, { author: belongsTo(authors, posts.authorId) });
}

class SignalRepository extends TableRepository<typeof signals>
{
    protected readonly table = signals;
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

    public static create(sku: string): OrderLine
    {
        return new OrderLine(Identity.pending(), Sku.of(sku));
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

    public addLine(line: OrderLine): void
    {
        this.lines.push(line);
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

/**
 * An aggregate root keeping its lines in a JavaScript private field,
 * which no proxy trap sees: a part reaches it without passing the way
 * into the root, so the commit's own check is what refuses another
 * request's part.
 */
class SealedOrder extends AggregateRoot<number>
{
    readonly #reference: string;
    readonly #lines: OrderLine[];

    private constructor(identity: Identity<number>, reference: string, lines: OrderLine[])
    {
        super(identity);
        this.#reference = reference;
        this.#lines = lines;
    }

    public static draft(reference: string): SealedOrder
    {
        return new SealedOrder(Identity.pending(), reference, []);
    }

    public static reconstitute(id: number, reference: string, lines: OrderLine[]): SealedOrder
    {
        return new SealedOrder(Identity.of(id), reference, lines);
    }

    public getReference(): string
    {
        return this.#reference;
    }

    public getLines(): readonly OrderLine[]
    {
        return this.#lines;
    }

    public addLine(line: OrderLine): void
    {
        this.#lines.push(line);
    }
}

class SealedOrderRepository extends AggregateRepository<typeof orders, SealedOrder, OrderParts>
{
    protected readonly table = orders;

    protected override readonly parts = parts(orders, {
        lines: ownsMany(orderLines, {
            via: orderLines.orderId,
            children: (order: SealedOrder) => order.getLines(),
            toDomain: (row) => OrderLine.reconstitute(row.id, row.sku),
            toRow: (line) => ({ sku: line.getSku().getValue() }),
        }),
    });

    protected toDomain(row: InferRow<typeof orders>, orderParts: OrderParts): SealedOrder
    {
        return SealedOrder.reconstitute(row.id, row.reference, orderParts.lines);
    }

    protected toRow(order: SealedOrder): InferInsert<typeof orders>
    {
        return { reference: order.getReference() };
    }
}

/** A base entity keeping a JavaScript private field, read by a method its subclasses inherit. */
class SealedAccount extends Entity<number>
{
    #balance: number;

    protected constructor(identity: Identity<number>, balance: number)
    {
        super(identity);
        this.#balance = balance;
    }

    public getBalance(): number
    {
        return this.#balance;
    }
}

/** A subclass adding nothing, so its balance is read only through the method it inherits. */
class SealedSavingsAccount extends SealedAccount
{
    public static open(balance: number): SealedSavingsAccount
    {
        return new SealedSavingsAccount(Identity.of(1), balance);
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

    /** Writes the private field alone, so only the proxy's own `set` trap stands in front of it. */
    public set body(body: string)
    {
        this.#body = body;
    }

    public get body(): string
    {
        return this.#body;
    }
}

/** An entity with a member named `then`, as a domain class may have. */
class Beacon extends Entity<number>
{
    public readonly then: string;

    private constructor(identity: Identity<number>, then: string)
    {
        super(identity);
        this.then = then;
    }

    public static create(then: string): Beacon
    {
        return new Beacon(Identity.pending(), then);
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
        .hold("order_lines", [{ id: 11, order_id: 1, sku: "SKU-1" }])
        .hold("signals", [{ id: 1, then: "SECRET-THEN", label: "SECRET-LABEL" }]);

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
    "Reflect.ownKeys()": (row) => Reflect.ownKeys(row),
    "Object.getOwnPropertyNames()": (row) => Object.getOwnPropertyNames(row),
    "Object.setPrototypeOf()": (row) => Object.setPrototypeOf(row, Object.prototype),
    "Object.isExtensible()": (row) => Object.isExtensible(row),
    "Object.freeze()": (row) => Object.freeze(row),
};

/** The values the signal row and the beacon hold, none of which may reach code outside their request. */
const SECRETS: readonly string[] = ["SECRET-THEN", "SECRET-LABEL", "SECRET-BEACON"];

/**
 * Every read a hostile name or a language mechanism makes of an object:
 * the property a promise reads, the conversion hooks, the prototype's
 * members, iteration, serialisation and copying. Outside the object's
 * request each must throw, or answer with nothing of the object.
 */
type HostileRead = (owned: Record<PropertyKey, unknown>) => unknown;

const HOSTILE_READS: Record<string, HostileRead> = {
    "then": (owned: Record<PropertyKey, unknown>) => owned["then"],
    "toJSON": (owned: Record<PropertyKey, unknown>) => owned["toJSON"],
    "valueOf": (owned: Record<PropertyKey, unknown>) => owned["valueOf"],
    "toString": (owned: Record<PropertyKey, unknown>) => owned["toString"],
    "constructor": (owned: Record<PropertyKey, unknown>) => owned["constructor"],
    "__proto__": (owned: Record<PropertyKey, unknown>) => owned["__proto__"],
    "catch": (owned: Record<PropertyKey, unknown>) => owned["catch"],
    "finally": (owned: Record<PropertyKey, unknown>) => owned["finally"],
    "Symbol.toPrimitive": (owned: Record<PropertyKey, unknown>) => owned[Symbol.toPrimitive],
    "Symbol.iterator": (owned: Record<PropertyKey, unknown>) => owned[Symbol.iterator],
    "`then` in": (owned: Record<PropertyKey, unknown>) => "then" in owned,
    "String()": (owned: Record<PropertyKey, unknown>) => String(owned),
    "a template literal": (owned: Record<PropertyKey, unknown>) => `${owned as unknown as string}`,
    "JSON.stringify()": (owned: Record<PropertyKey, unknown>) => JSON.stringify(owned),
    "a spread copy": (owned: Record<PropertyKey, unknown>) => ({ ...owned }),
    "Object.entries()": (owned: Record<PropertyKey, unknown>) => Object.entries(owned),
    "Object.assign()": (owned: Record<PropertyKey, unknown>) => Object.assign({}, owned),
    "structuredClone()": (owned: Record<PropertyKey, unknown>) => structuredClone(owned),
    "inspect()": (owned: Record<PropertyKey, unknown>) => inspect(owned),
};

/** What a read outside the object's request gave, rendered so a leaked secret would show in it. */
function renderedOutcomeOf(read: () => unknown, owned: object): string
{
    try
    {
        const value = read();

        return value === owned ? "the object itself" : inspect(value, { depth: 6 });
    }
    catch (failure)
    {
        return failure instanceof Error ? `${failure.name}: ${failure.message}` : String(failure);
    }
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

describe("a request-owned object from another request's scope", () => {
    test.each(Object.entries(PROPERTY_ACCESSES))("%s of a row another request loaded is refused with RequestOwnedObjectError (other-request), naming the table and no value", async (_access, access) => {
        bindBlog();
        const repository = new PostRepository();
        const loadedElsewhere = await runInTestRequestScope(async () => await repository.findOrFail(1));

        const refusal = await runInTestRequestScope(async () => FailureCapture.thrown(() => access(loadedElsewhere as unknown as Record<string, unknown>), RequestOwnedObjectError));

        expect(refusal.reason).toBe("other-request");
        expect(refusal.tableName).toBe("posts");
        expect(refusal.entityName).toBeNull();
        expect(refusal.message).toContain("a row of table 'posts' belongs to the request it was loaded or made in, and this is another request");
        expect(refusal.message).not.toContain("First");
    });

    test("an entity another request loaded is refused naming its class and table, and its parts are refused as their own objects", async () => {
        bindBlog();
        const repository = new OrderRepository();
        const [loadedElsewhere, lineLoadedElsewhere] = await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(1);

            return [order, order.getLines()[0]] as const;
        });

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
        const [post, author] = await runInTestRequestScope(async () =>
        {
            const loadedPost = await repository.with(repository.relations.author).findOrFail(1);

            return [loadedPost, loadedPost.author] as const;
        });

        await runInTestRequestScope(async () =>
        {
            // The relation property is the post's own, so reaching the
            // author through it is refused at the post.
            expect(FailureCapture.thrown(() => post.author, RequestOwnedObjectError).tableName).toBe("posts");
        });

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
            expect(refusal.message).toContain("an object belongs to the request it was loaded or made in");
        });
    });

    test("an entity constructed in a request belongs to it before it is ever staged, and names its class", async () => {
        bindBlog();
        const draftedElsewhere = await runInTestRequestScope(async () => Order.draft("ORD-9"));

        await runInTestRequestScope(async () =>
        {
            const refusal = FailureCapture.thrown(() => draftedElsewhere.getReference(), RequestOwnedObjectError);

            expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["other-request", null, "Order"]);
            expect(refusal.message).toContain("an entity of class 'Order' belongs to the request it was loaded or made in");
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

    test("the object's own refusal comes first: staging or loading another request's object is RequestOwnedObjectError, with nothing sent", async () => {
        const { database } = bindBlog();
        const repository = new PostRepository();
        const loadedElsewhere = await runInTestRequestScope(async () => await repository.findOrFail(1));
        const statementCountBefore = database.statements().length;

        await runInTestRequestScope(async () =>
        {
            expect(FailureCapture.thrown(() => repository.stage(loadedElsewhere), RequestOwnedObjectError).reason).toBe("other-request");
            expect((await FailureCapture.rejection(async () => await repository.load(loadedElsewhere, repository.relations.author), RequestOwnedObjectError)).reason).toBe("other-request");
        });

        expect(database.statements().length).toBe(statementCountBefore);
    });

});

describe("a command called in-process is part of its caller's request", () => {
    test("the command reads its caller's objects and the caller reads the command's, after the command ends too, while each stages only its own", async () => {
        bindBlog();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const callersPost = await repository.findOrFail(1);
            const callerFrame = RequestScope.currentFrame();

            const commandsPost = await runInEndingTestRequestScope(async () =>
            {
                expect(callersPost.title).toBe("First");

                const refusal = FailureCapture.thrown(() => repository.stage(callersPost), CrossRequestEntityError);

                // The same request, another unit of work: the message says so.
                expect(refusal.tableName).toBe("posts");
                expect(refusal.message).toContain("that another unit of work tracks — a command's called in-process, or its caller's");

                return await repository.findOrFail(1);
            }, { outcome: "completed" }, { parentFrame: callerFrame });

            // The command's scope has ended, and its unit of work with it;
            // the row it loaded is still its request's.
            expect(commandsPost).not.toBe(callersPost);
            expect(commandsPost.title).toBe("First");
            expect(FailureCapture.thrown(() => repository.stage(commandsPost), CrossRequestEntityError).tableName).toBe("posts");
        });
    });

    test("its afterCommit() callback, handed to the caller's transaction, reads the row it made when the caller's COMMIT runs it", async () => {
        const { database, transport } = bindBlog();
        const repository = new PostRepository();
        const seenTitles: string[] = [];

        await runInTestRequestScope(async () =>
        {
            const callerFrame = RequestScope.currentFrame();

            await database.engine.transactional(async () =>
            {
                await runInEndingTestRequestScope(async () =>
                {
                    const post = repository.make({ title: "made by the command", authorId: 7 });

                    repository.stage(post);
                    database.engine.afterCommit(() =>
                    {
                        seenTitles.push(post.title);
                    });
                    await database.engine.commit();
                }, { outcome: "completed" }, { parentFrame: callerFrame });

                expect(seenTitles).toEqual([]);
            });
        });
        await flushTestLogger();

        expect(seenTitles).toEqual(["made by the command"]);
        expect(transport.records().filter((record) => record.level >= LogLevel.ERROR)).toEqual([]);
    });

    test("the command's objects are refused once the caller's request ends, and to another request before then", async () => {
        bindBlog();
        const repository = new PostRepository();
        const fromEndedRequest = await runInEndingTestRequestScope(async () =>
        {
            const callerFrame = RequestScope.currentFrame();

            return await runInEndingTestRequestScope(async () => await repository.findOrFail(1), { outcome: "completed" }, { parentFrame: callerFrame });
        });
        const fromLiveRequest = await runInTestRequestScope(async () =>
        {
            const callerFrame = RequestScope.currentFrame();

            return await runInEndingTestRequestScope(async () => await repository.findOrFail(1), { outcome: "completed" }, { parentFrame: callerFrame });
        });

        expect(FailureCapture.thrown(() => fromEndedRequest.title, RequestOwnedObjectError).reason).toBe("request-ended");

        await runInTestRequestScope(async () =>
        {
            expect(FailureCapture.thrown(() => fromLiveRequest.title, RequestOwnedObjectError).reason).toBe("other-request");
        });
    });
});

describe("runInScope() opens a request of its own", () => {
    test("its objects are refused in the request that called it, and the caller's are refused inside it", async () => {
        bindBlog();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const callersPost = await repository.findOrFail(1);

            const scopesPost = await createTestServiceContainer().runInScope(async () =>
            {
                expect(FailureCapture.thrown(() => callersPost.title, RequestOwnedObjectError).reason).toBe("other-request");

                return await repository.findOrFail(1);
            });

            expect(FailureCapture.thrown(() => scopesPost.title, RequestOwnedObjectError).reason).toBe("request-ended");
            expect(callersPost.title).toBe("First");
        });
    });

    test("a callback it hands to an enclosing transaction runs after it ended, so it reads what it copied, and reading the scope's row there is refused", async () => {
        const { database, transport } = bindBlog();
        const repository = new PostRepository();
        const seenTitles: string[] = [];

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                await createTestServiceContainer().runInScope(async () =>
                {
                    const post = repository.make({ title: "made in a scope of its own", authorId: 7 });
                    const copiedTitle = post.title;

                    repository.stage(post);
                    database.engine.afterCommit(() =>
                    {
                        seenTitles.push(copiedTitle);
                        seenTitles.push(post.title);
                    });
                    await database.engine.commit();
                });
            });
        });
        await flushTestLogger();

        const hookFailures = transport.records().filter((record) => record.level === LogLevel.ERROR);

        expect(seenTitles).toEqual(["made in a scope of its own"]);
        expect(hookFailures).toHaveLength(1);
        expect(String((hookFailures[0]?.context as { readonly error: unknown }).error)).toContain("a row of table 'posts' belongs to a request that has ended");
    });
});

describe("the framework's own bookkeeping on a request's objects", () => {
    test("a rollback from the enclosing request undoes a flush that runInScope() made while it still runs: the row gives up its key, and no undo fails", async () => {
        const { database, transport } = bindBlog();
        const repository = new PostRepository();
        let openGate: () => void = () => undefined;
        const gate = new Promise<void>((resolve) =>
        {
            openGate = resolve;
        });
        let markFlushed: () => void = () => undefined;
        const flushed = new Promise<void>((resolve) =>
        {
            markFlushed = resolve;
        });
        let scopeReadings: Promise<readonly boolean[]> = Promise.resolve([]);

        await runInTestRequestScope(async () =>
        {
            const enclosingFailure = await database.engine.transactional(async () =>
            {
                scopeReadings = createTestServiceContainer().runInScope(async () =>
                {
                    const post = repository.make({ title: "flushed, then rolled back", authorId: 7 });

                    repository.stage(post);
                    await database.engine.commit();
                    markFlushed();
                    await gate;

                    return [Object.hasOwn(post, "id"), database.engine.isTracked(post)];
                });
                await flushed;

                throw new Error("the enclosing work fails while runInScope() still runs");
            }).then(() => null, (failure: unknown) => failure);

            expect((enclosingFailure as Error).message).toBe("the enclosing work fails while runInScope() still runs");
        });

        openGate();

        expect(await scopeReadings).toEqual([false, false]);

        await flushTestLogger();

        expect(transport.records().filter((record) => record.level >= LogLevel.ERROR)).toEqual([]);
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

    test("a setter that writes only a JavaScript private field is refused from another request, since the proxy's set trap stands in front of it", async () => {
        bindBlog();
        const owningStore = new RequestScopedInstanceStore();
        const sealed = await runInTestRequestScope(async () => SealedNote.reconstitute(1, "sealed"), { store: owningStore });

        await runInTestRequestScope(async () =>
        {
            expect(FailureCapture.thrown(() =>
            {
                sealed.body = "written from another request";
            }, RequestOwnedObjectError).reason).toBe("other-request");
        });

        expect(runInTestRequestScope(() => sealed.getBody(), { store: owningStore })).toBe("sealed");
    });
});

describe("a request-owned object outside any request scope", () => {
    // Regression: code outside any request could read a live request's
    // object, so a timer or a listener set at boot — or another request
    // stepping outside its frame — could carry its values anywhere.
    test("is refused while its request lives, since no request runs that code (outside-request), and once its request has ended (request-ended)", async () => {
        bindBlog();
        const repository = new PostRepository();
        const stillOwned = await runInTestRequestScope(async () => await repository.findOrFail(1));
        const ended = await runInEndingTestRequestScope(async () => await repository.findOrFail(1));

        expect(FailureCapture.thrown(() => stillOwned.title, RequestOwnedObjectError).reason).toBe("outside-request");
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

    test("a class instance holding a row, such as a Result, is copied at the call as well, so the record formats after the request ended", async () => {
        const { transport } = bindBlog();
        const repository = new PostRepository();

        await runInEndingTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);

            log().channel("Application").info("post found", { found: Result.ok(post) });
        });
        await flushTestLogger();

        const record = transport.records().find((candidate) => candidate.message === "post found");
        const found = (record?.context as { readonly found: { readonly ok: boolean; readonly value: unknown; readonly error: unknown } }).found;

        expect(found).toEqual({ ok: true, value: { id: 1, title: "First", authorId: 7 }, error: undefined });
        expect(RequestOwnedObjectMarker.marks(found.value)).toBe(false);
        expect(JSON.stringify(record?.context)).toBe('{"found":{"ok":true,"value":{"id":1,"title":"First","authorId":7}}}');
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

    test("another request's row is logged as the placeholder console.log shows for it, and the log call does not throw", async () => {
        const { transport } = bindBlog();
        const repository = new PostRepository();
        const loadedElsewhere = await runInTestRequestScope(async () => await repository.findOrFail(1));

        await runInTestRequestScope(async () =>
        {
            log().channel("Application").info("cached post", { post: loadedElsewhere, page: [loadedElsewhere], found: Result.ok(loadedElsewhere) });
        });
        await flushTestLogger();

        const record = transport.records().find((candidate) => candidate.message === "cached post");
        const placeholder = "[a row of table 'posts', which belongs to another request]";

        expect(record?.context).toEqual({ post: placeholder, page: [placeholder], found: { ok: true, value: placeholder, error: undefined } });
        expect(JSON.stringify(record?.context)).not.toContain("First");
    });

    test("an array read off an object, kept past its request, is logged as its placeholder too, and the log call does not throw", async () => {
        const { transport } = bindBlog();
        const repository = new OrderRepository();
        const endedLines = await runInEndingTestRequestScope(async () => (await repository.findOrFail(1)).getLines());

        log().channel("Application").info("ended lines", { lines: endedLines, nested: { lines: [endedLines] } });
        await flushTestLogger();

        const context = transport.records().find((candidate) => candidate.message === "ended lines")?.context as { readonly lines: unknown; readonly nested: { readonly lines: readonly unknown[] } };

        expect(typeof context.lines).toBe("string");
        expect(context.nested.lines).toEqual([context.lines]);
        expect(String(context.lines)).toContain("request has ended");
        expect(JSON.stringify(context)).not.toContain("SKU-1");
    });

    test("a row, or an entity, whose request has ended is logged as its placeholder, from a frame or none", async () => {
        const { transport } = bindBlog();
        const postRepository = new PostRepository();
        const orderRepository = new OrderRepository();
        const [endedPost, endedOrder] = await runInEndingTestRequestScope(async () => [await postRepository.findOrFail(1), await orderRepository.findOrFail(1)] as const);

        log().channel("Application").info("ended, frameless", { post: endedPost, order: endedOrder });
        await runInTestRequestScope(async () =>
        {
            log().channel("Application").info("ended, in a request", { post: endedPost });
        });
        await flushTestLogger();

        const frameless = transport.records().find((candidate) => candidate.message === "ended, frameless");
        const inRequest = transport.records().find((candidate) => candidate.message === "ended, in a request");

        expect(frameless?.context).toEqual({
            post: "[a row of table 'posts', whose request has ended]",
            order: "[an entity of class 'Order' (table 'orders'), whose request has ended]",
        });
        expect(inRequest?.context).toEqual({ post: "[a row of table 'posts', whose request has ended]" });
    });
});

describe("inspecting a request-owned object", () => {
    test("in its own request, console.log's inspection renders the object it stands for, an entity under its class", async () => {
        bindBlog();
        const posts = new PostRepository();
        const orders = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await posts.findOrFail(1);
            const order = await orders.findOrFail(1);

            expect(Bun.inspect(post)).toBe("{ id: 1, title: 'First', authorId: 7 }");
            expect(inspect(post)).toBe("{ id: 1, title: 'First', authorId: 7 }");
            expect(Bun.inspect(order)).toStartWith("Order {");
            expect(Bun.inspect(order)).toContain("reference: 'ORD-1'");
        });
    });

    test("from another request, it is named with no value, inspection hooks disabled included, since the proxy's target holds none of its values", async () => {
        bindBlog();
        const repository = new PostRepository();
        const loadedElsewhere = await runInTestRequestScope(async () => await repository.findOrFail(1));

        await runInTestRequestScope(async () =>
        {
            expect(Bun.inspect(loadedElsewhere)).toBe("[a row of table 'posts', which belongs to another request]");
            expect(inspect(loadedElsewhere)).toBe("[a row of table 'posts', which belongs to another request]");
            expect(Bun.inspect({ cached: loadedElsewhere })).not.toContain("First");
            expect(inspect(loadedElsewhere, { customInspect: false })).not.toContain("First");
            expect(inspect(loadedElsewhere, { showProxy: true, showHidden: true })).not.toContain("First");
        });
    });

    test("a tool that reads the inspection hook through the proxy, rather than off its target, gets the hook, which names the object the same way", async () => {
        bindBlog();
        const repository = new PostRepository();
        const loadedElsewhere = await runInTestRequestScope(async () => await repository.findOrFail(1));

        await runInTestRequestScope(async () =>
        {
            const inspectionHook = (loadedElsewhere as unknown as Record<symbol, unknown>)[Symbol.for("nodejs.util.inspect.custom")];

            expect(typeof inspectionHook).toBe("function");
            expect((inspectionHook as (depth: number, options: object, render: typeof inspect) => string).call(loadedElsewhere, 2, {}, inspect))
                .toBe("[a row of table 'posts', which belongs to another request]");
        });
    });

    test("once its request has ended, it is named as ended, from any frame or none", async () => {
        bindBlog();
        const repository = new PostRepository();
        const loadedInEndedRequest = await runInEndingTestRequestScope(async () => await repository.findOrFail(1));

        expect(Bun.inspect(loadedInEndedRequest)).toBe("[a row of table 'posts', whose request has ended]");
        expect(inspect(loadedInEndedRequest, { customInspect: false })).not.toContain("First");
    });
});

describe("what an object the ORM hands out refuses in its own request", () => {
    test("freezing, sealing and preventing extensions throw a TypeError saying why, and the object stays usable and committable", async () => {
        const { database } = bindBlog();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);

            for (const lockObject of [Object.freeze, Object.seal, Object.preventExtensions])
            {
                const refusal = FailureCapture.thrown(() => lockObject(post), TypeError);

                expect(refusal.message).toContain("An object the ORM hands out cannot be frozen, sealed or made non-extensible");
            }

            expect(Object.isExtensible(post)).toBe(true);

            post.title = "edited after the refusals";
            repository.stage(post);
            await database.engine.commit();
        });

        expect(database.writeStatements()).toHaveLength(1);
        expect(database.writeStatements()[0]).toContain('update "posts"');
    });

    test("a change of prototype is made on the object and on its proxy alike, so what instanceof says and what its methods do agree", async () => {
        bindBlog();
        const repository = new OrderRepository();

        const renamingPrototype: object = Object.create(Order.prototype, {
            getReference: {
                value: function(this: Order): string
                {
                    return `renamed ${Order.prototype.getReference.call(this)}`;
                },
            },
        });

        await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(1);

            Object.setPrototypeOf(order, renamingPrototype);

            expect(Object.getPrototypeOf(order)).toBe(renamingPrototype);
            expect(order).toBeInstanceOf(Order);
            expect(order.getReference()).toBe("renamed ORD-1");
        });
    });
});

describe("no read hands out anything of an object outside its request", () => {
    /** The row and the entity, made in a request that `endsFirst` says has ended or still runs. */
    async function ownedElsewhere(endsFirst: boolean): Promise<readonly [Record<PropertyKey, unknown>, Record<PropertyKey, unknown>]>
    {
        const repository = new SignalRepository();
        const load = async (): Promise<readonly [Record<PropertyKey, unknown>, Record<PropertyKey, unknown>]> =>
            [await repository.findOrFail(1) as Record<PropertyKey, unknown>, Beacon.create("SECRET-BEACON") as unknown as Record<PropertyKey, unknown>];

        return endsFirst ? await runInEndingTestRequestScope(load) : await runInTestRequestScope(load);
    }

    describe.each([
        ["from another request", false],
        ["after their own request ended", true],
    ] as const)("%s", (_where, endsFirst) => {
        test.each(Object.entries(HOSTILE_READS))("%s throws or answers with nothing of a row or an entity", async (_name, read) => {
            bindBlog();
            const [signal, beacon] = await ownedElsewhere(endsFirst);

            const rendered = await runInTestRequestScope(() => [renderedOutcomeOf(() => read(signal), signal), renderedOutcomeOf(() => read(beacon), beacon)]);

            for (const outcome of rendered)
            {
                for (const secret of SECRETS)
                {
                    expect(outcome).not.toContain(secret);
                }
            }
        });

        test("`then` answers undefined, so a promise settles with the object and learns nothing of it", async () => {
            bindBlog();
            const [signal, beacon] = await ownedElsewhere(endsFirst);

            await runInTestRequestScope(async () =>
            {
                expect([signal["then"], beacon["then"]]).toEqual([undefined, undefined]);
                expect(await Promise.resolve(signal)).toBe(signal);
                expect(await Promise.resolve(beacon)).toBe(beacon);
            });
        });
    });

    test("in their own request, `then` is the object's own: the column's value, and the entity's member", async () => {
        bindBlog();
        const repository = new SignalRepository();

        await runInTestRequestScope(async () =>
        {
            const signal = await repository.findOrFail(1) as Record<PropertyKey, unknown>;
            const beacon = Beacon.create("SECRET-BEACON") as unknown as Record<PropertyKey, unknown>;

            expect([signal["then"], beacon["then"]]).toEqual(["SECRET-THEN", "SECRET-BEACON"]);
            // A string `then` is no thenable, so awaiting the object settles with it.
            expect(await Promise.resolve(signal)).toBe(signal);
        });
    });
});

describe("a unit of work holds only objects that belong to its request", () => {
    test("a row made, committed and found again in its request is the same object, still the request's own", async () => {
        const { database } = bindBlog();
        const repository = new PostRepository();

        const madeRow = await runInTestRequestScope(async () =>
        {
            const made = repository.make({ title: "Made here", authorId: 7 });

            repository.stage(made);
            await database.engine.commit();

            const found = await repository.findOrFail(repository.persisted(made).id);

            expect(found as object).toBe(made as object);
            expect(RequestOwnedObjectMarker.KEY in found).toBe(true);

            return found;
        });

        await runInTestRequestScope(() =>
        {
            expect(FailureCapture.thrown(() => madeRow.title, RequestOwnedObjectError).reason).toBe("other-request");
        });
    });

    // Regression: a plain object was staged and, once committed, tracked
    // as it was, so the identity map handed it to the request's later
    // reads unowned, and a request it was cached for could read and
    // change it.
    test("a plain object is refused before it can be tracked, so no unowned object ever enters the identity map", async () => {
        const { database } = bindBlog();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const literal = { title: "A literal", authorId: 7 };

            expect(FailureCapture.thrown(() => repository.stage(literal), UntrackedRowError).reason).toBe("not-request-owned");

            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
    });

    test("a part another request built is refused on its way into a root of this request, before any SQL, and the part is never read", async () => {
        const { database } = bindBlog();
        const lineBuiltElsewhere = await runInTestRequestScope(() => OrderLine.create("SKU-ELSEWHERE"));

        const refusal = await runInTestRequestScope(async () =>
        {
            const order = Order.draft("ORD-2");
            const refused = FailureCapture.thrown(() => order.addLine(lineBuiltElsewhere), RequestOwnedObjectError);

            expect(order.getLines()).toHaveLength(0);
            await database.engine.commit();

            return refused;
        });

        expect(refusal.reason).toBe("other-request");
        expect(refusal.entityName).toBe("OrderLine");
        expect(refusal.message).not.toContain("SKU-ELSEWHERE");
        expect(database.writeStatements()).toEqual([]);
    });

    test("a root keeping its parts in a #private field, which the way in cannot see, holding a part another request built is refused at the commit before any SQL, and the part is never read", async () => {
        const { database } = bindBlog();
        const repository = new SealedOrderRepository();
        const lineBuiltElsewhere = await runInTestRequestScope(() => OrderLine.create("SKU-ELSEWHERE"));

        const outcome = await runInTestRequestScope(async () =>
        {
            const order = SealedOrder.draft("ORD-2");

            order.addLine(lineBuiltElsewhere);
            repository.stage(order);

            const refusal = await FailureCapture.rejection(async () => await database.engine.commit(), RequestOwnedObjectError);

            // The root is this request's own, so the request can drop it.
            database.engine.discard();
            await database.engine.commit();

            return { reason: refusal.reason, entityName: refusal.entityName, message: refusal.message };
        });

        expect(outcome.reason).toBe("other-request");
        expect(outcome.entityName).toBe("OrderLine");
        expect(outcome.message).not.toContain("SKU-ELSEWHERE");
        expect(database.writeStatements()).toEqual([]);
    });
});

describe("an entity's methods and accessors check the entity they run on", () => {
    /** The note's body accessor, as its class defines it. */
    function bodyAccessor(): PropertyDescriptor
    {
        return Object.getOwnPropertyDescriptor(SealedNote.prototype, "body") as PropertyDescriptor;
    }

    test("a member borrowed from an entity's prototype and called on another request's entity is refused, so its #private fields are never read", async () => {
        bindBlog();
        const [noteElsewhere, accountElsewhere] = await runInTestRequestScope(() => [SealedNote.reconstitute(1, "SECRET-BODY"), SealedSavingsAccount.open(1234)] as const);

        const refusals = await runInTestRequestScope(() => [
            FailureCapture.thrown(() => SealedNote.prototype.getBody.call(noteElsewhere), RequestOwnedObjectError),
            FailureCapture.thrown(() => bodyAccessor().get?.call(noteElsewhere), RequestOwnedObjectError),
            FailureCapture.thrown(() => bodyAccessor().set?.call(noteElsewhere, "SNEAKED"), RequestOwnedObjectError),
            FailureCapture.thrown(() => SealedAccount.prototype.getBalance.call(accountElsewhere), RequestOwnedObjectError),
        ]);

        expect(refusals.map((refusal) => [refusal.reason, refusal.entityName])).toEqual([
            ["other-request", "SealedNote"],
            ["other-request", "SealedNote"],
            ["other-request", "SealedNote"],
            ["other-request", "SealedSavingsAccount"],
        ]);
        expect(refusals.map((refusal) => refusal.message).join(" ")).not.toContain("SECRET-BODY");
        expect(refusals.map((refusal) => refusal.message).join(" ")).not.toContain("1234");
        expect(await runInTestRequestScope(() => FailureCapture.thrown(() => noteElsewhere.body, RequestOwnedObjectError).reason)).toBe("other-request");
    });

    test("one borrowed by code no request runs, or after the entity's request has ended, is refused the same way", async () => {
        bindBlog();
        const noteOfALiveRequest = await runInTestRequestScope(() => SealedNote.reconstitute(1, "SECRET-BODY"));
        const noteOfAnEndedRequest = await runInEndingTestRequestScope(() => SealedNote.reconstitute(2, "SECRET-BODY"));

        expect([
            FailureCapture.thrown(() => SealedNote.prototype.getBody.call(noteOfALiveRequest), RequestOwnedObjectError).reason,
            FailureCapture.thrown(() => SealedNote.prototype.getBody.call(noteOfAnEndedRequest), RequestOwnedObjectError).reason,
        ]).toEqual(["outside-request", "request-ended"]);
    });

    test("in the entity's own request its members work as written: called through it, borrowed, inherited, read and written as accessors, with their names and arity kept", async () => {
        bindBlog();

        await runInTestRequestScope(() =>
        {
            const note = SealedNote.reconstitute(1, "body");
            const account = SealedSavingsAccount.open(50);

            expect([note.getBody(), SealedNote.prototype.getBody.call(note), account.getBalance(), SealedAccount.prototype.getBalance.call(account)]).toEqual(["body", "body", 50, 50]);

            note.body = "changed";

            expect([note.body, note.getBody(), note.getId()]).toEqual(["changed", "changed", 1]);
            expect(note.getBody).toBe(SealedNote.prototype.getBody);
            expect([SealedNote.prototype.getBody.name, SealedNote.prototype.getBody.length, SealedAccount.prototype.getBalance.name]).toEqual(["getBody", 0, "getBalance"]);
            expect([bodyAccessor().get?.name, bodyAccessor().set?.name, bodyAccessor().set?.length]).toEqual(["get body", "set body", 1]);
        });
    });

    test("an entity made outside any request is no request's, so its guarded members run on it unchecked", () => {
        bindBlog();
        const madeOutside = SealedNote.reconstitute(3, "made outside any request");

        expect([SealedNote.prototype.getBody.call(madeOutside), madeOutside.body]).toEqual(["made outside any request", "made outside any request"]);
    });
});
