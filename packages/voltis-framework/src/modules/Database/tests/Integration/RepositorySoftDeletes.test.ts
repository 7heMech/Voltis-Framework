import { afterEach, describe, expect, test } from "bun:test";

import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { belongsTo } from "@voltis/modules/Database/Orm/Helpers/belongsTo";
import { ownsMany } from "@voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "@voltis/modules/Database/Orm/Helpers/parts";
import { relations } from "@voltis/modules/Database/Orm/Helpers/relations";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { resetBoundClock } from "@voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Entity } from "@voltis/modules/Domain/Entity";
import { Identity } from "@voltis/modules/Domain/Identity";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * How repositories write and read a table with the `softDeletes`
 * option: `remove()` retires an object — an UPDATE setting its
 * soft-delete column at the commit's time — and leaves it tracked,
 * marked retired, so `find()` skips it unless a `withTrashed()` or
 * `onlyTrashed()` view asks; `restore()` saves it with its retirement
 * cleared; `hardDelete()` deletes it on any table; an aggregate's
 * retirement leaves its parts; and a rollback puts all of it back.
 *
 * The fake evaluates no WHERE beyond a select's first key comparison
 * and changes nothing an UPDATE writes, so the cases pin the statements
 * sent and what the unit of work does in memory; the live smoke checks
 * what Postgres makes of them.
 */

const users = table("users", { id: idPrimaryKey(), name: text(), ...softDeletes() }, { softDeletes: true });
const posts = table("posts", { id: idPrimaryKey(), title: text(), authorId: foreignId((): ReferencedColumn => users.id) });
const notes = table("notes", { id: idPrimaryKey(), body: text() });
const orders = table("orders", { id: idPrimaryKey(), reference: text(), ...softDeletes() }, { softDeletes: true });
const orderLines = table("order_lines", {
    id: idPrimaryKey(),
    orderId: foreignId((): ReferencedColumn => orders.id),
    sku: text(),
    ...softDeletes(),
}, { softDeletes: "deletedAt" });

class UserRepository extends TableRepository<typeof users>
{
    protected readonly table = users;
}

class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId),
    });
}

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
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

    public dropLine(line: OrderLine): void
    {
        this.lines.splice(this.lines.indexOf(line), 1);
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

/** The time every commit in these cases stamps, read from the frozen clock. */
const COMMIT_TIME = Instant.fromIso("2026-10-15T12:00:00Z");

/** When the retired rows below were retired; the fake hands cells back undecoded. */
const RETIRED_AT = "2026-10-01 00:00:00+00";

const boundDatabases: FakeOrmDatabase[] = [];

/** The fake for one case: ann, live, and bob, retired; a post by each; a note; an order of two lines. */
function bindStoredRows(): FakeOrmDatabase
{
    Clock.bind(new FrozenClock(COMMIT_TIME));

    const database = FakeOrmDatabase.bind()
        .hold("users", [{ id: 1, name: "ann", deleted_at: null }, { id: 2, name: "bob", deleted_at: RETIRED_AT }])
        .hold("posts", [{ id: 1, title: "by ann", author_id: 1 }, { id: 2, title: "by bob", author_id: 2 }])
        .hold("notes", [{ id: 1, body: "a note" }])
        .hold("orders", [{ id: 7, reference: "R-7", deleted_at: null }])
        .hold("order_lines", [{ id: 71, order_id: 7, sku: "A", deleted_at: null }, { id: 72, order_id: 7, sku: "B", deleted_at: null }]);

    boundDatabases.push(database);

    return database;
}

/** The statements sent while `work` ran. */
async function statementsDuring(database: FakeOrmDatabase, work: () => Promise<unknown>): Promise<readonly string[]>
{
    const statementsBefore = database.statements().length;

    await work();

    return database.statements().slice(statementsBefore).map((statement) => statement.text);
}

async function failureOf(work: () => Promise<unknown> | unknown): Promise<unknown>
{
    try
    {
        await work();
    }
    catch (failure)
    {
        return failure;
    }

    return null;
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }

    resetBoundClock();
});

describe("removing an object of a table with the softDeletes option", () => {
    test("retires it: one UPDATE setting its soft-delete column to the commit's time, and no DELETE", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const ann = await repository.findOrFail(1);

            repository.remove(ann);
            await database.engine.commit();

            expect(ann.deletedAt).toBe(COMMIT_TIME);
            expect(database.engine.isTracked(ann)).toBe(true);
        });

        expect(database.writeStatements()).toEqual(['update "users" set "deleted_at" = $1 where "users"."id" = $2 and "users"."deleted_at" is null']);
        expect(database.statements().at(-1)?.parameters).toEqual([COMMIT_TIME, 1]);
    });

    test("leaves it tracked, marked retired: find() skips it and asks the database, while a withTrashed() or onlyTrashed() view answers it as held", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const ann = await repository.findOrFail(1);

            repository.remove(ann);
            await database.engine.commit();

            const plainFind = await statementsDuring(database, async () => await repository.find(1));
            const viewFinds = await statementsDuring(database, async () =>
            {
                expect(await repository.withTrashed().find(1)).toBe(ann);
                expect(await repository.onlyTrashed().find(1)).toBe(ann);
            });

            expect(plainFind).toHaveLength(1);
            expect(plainFind[0]).toContain('"users"."deleted_at" is null');
            expect(viewFinds).toEqual([]);
        });
    });

    test("an onlyTrashed() view asks the database for an object the request holds live, reading only retired rows", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            await repository.findOrFail(1);

            // The held ann is live, so this view cannot answer her from
            // the identity map: only the database knows its retired rows.
            const onlyRetiredFind = await statementsDuring(database, async () => await repository.onlyTrashed().find(1));

            expect(onlyRetiredFind).toHaveLength(1);
            expect(onlyRetiredFind[0]).toContain('"users"."deleted_at" is not null');
        });
    });

    test("an object already retired is left as it is: removing it again writes nothing", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const bob = await repository.withTrashed().findOrFail(2);

            repository.remove(bob);
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
    });

    test("hardDelete() deletes the row on a soft-delete table, and the object stops being tracked", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const ann = await repository.findOrFail(1);

            repository.hardDelete(ann);
            await database.engine.commit();

            expect(database.engine.isTracked(ann)).toBe(false);
        });

        expect(database.writeStatements()).toEqual(['delete from "users" where "users"."id" = any($1)']);
    });

    test("remove() still deletes on a table without the option", async () => {
        const database = bindStoredRows();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            repository.remove(await repository.findOrFail(1));
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual(['delete from "notes" where "notes"."id" = any($1)']);
    });

    test("a rollback that undoes the retirement puts the object back: its column, and find() answering it as held", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const ann = await repository.findOrFail(1);
            const rolledBack = new Error("the work after the retirement failed");

            const failure = await failureOf(async () => await database.engine.transactional(async () =>
            {
                repository.remove(ann);
                await database.engine.commit();
                expect(ann.deletedAt).toBe(COMMIT_TIME);

                throw rolledBack;
            }));

            expect(failure).toBe(rolledBack);
            expect(ann.deletedAt).toBeNull();
            expect(await statementsDuring(database, async () => expect(await repository.find(1)).toBe(ann))).toEqual([]);
        });
    });
});

describe("retiring a row that is no longer live", () => {
    // The fake answers the retirement's UPDATE with no row, as Postgres
    // does when the row was retired or deleted since the load; the live
    // suite tells the two apart.
    test("a retirement that matches no live row is no failure: the object is held as retired, with its values as loaded", async () => {
        const database = bindStoredRows().answerNoRowsToNextStatementContaining('update "users"');
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const ann = await repository.findOrFail(1);

            repository.remove(ann);
            await database.engine.commit();

            // The row's retirement time is not this commit's, so the
            // object keeps the value it was loaded with.
            expect(ann.deletedAt).toBeNull();
            expect(database.engine.isTracked(ann)).toBe(true);
            expect(await statementsDuring(database, async () => expect(await repository.onlyTrashed().find(1)).toBe(ann))).toEqual([]);
            expect(await statementsDuring(database, async () => await database.engine.commit())).toEqual([]);
        });

        expect(database.writeStatements()).toEqual(['update "users" set "deleted_at" = $1 where "users"."id" = $2 and "users"."deleted_at" is null']);
    });

    test("beside other writes, it fails none of them: the commit's transaction commits, and the other object takes what was written", async () => {
        const database = bindStoredRows().answerNoRowsToNextStatementContaining('update "users"');
        const userRepository = new UserRepository();
        const noteRepository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const ann = await userRepository.findOrFail(1);
            const note = await noteRepository.findOrFail(1);

            userRepository.remove(ann);
            note.body = "edited";
            noteRepository.stage(note);
            await database.engine.commit();

            // The note's edit was written, so staging it again writes nothing.
            noteRepository.stage(note);
            expect(await statementsDuring(database, async () => await database.engine.commit())).toEqual([]);
        });

        const sent = database.statements().map((statement) => statement.text);

        expect(sent).toContain('update "users" set "deleted_at" = $1 where "users"."id" = $2 and "users"."deleted_at" is null');
        expect(sent).toContain('update "notes" set "body" = $1 where "notes"."id" = $2');
        expect(sent.at(-1)).toBe("commit");
    });
});

describe("restoring a retired object", () => {
    test("saves it with its soft-delete column cleared and its other changes, and find() answers it as held again", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const bob = await repository.withTrashed().findOrFail(2);

            bob.name = "robert";
            repository.restore(bob);
            await database.engine.commit();

            expect(bob.deletedAt).toBeNull();
            expect(await statementsDuring(database, async () => expect(await repository.find(2)).toBe(bob))).toEqual([]);
        });

        expect(database.writeStatements()).toEqual(['update "users" set "name" = $1, "deleted_at" = $2 where "users"."id" = $3']);
        expect(database.statements().find((statement) => statement.text.startsWith("update"))?.parameters).toEqual(["robert", null, 2]);
    });

    test("restoring a live object is a save: with nothing changed, nothing is written", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            repository.restore(await repository.findOrFail(1));
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
    });

    test("restoring an object never saved is a save too: it is inserted, as stage() would", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const cat = repository.make({ name: "cat" });

            // Regression: with nothing of it stored, restore() once left it
            // out of the commit without a word.
            repository.restore(cat);
            await database.engine.commit();

            expect(database.engine.isTracked(cat)).toBe(true);
        });

        expect(database.writeStatements()).toEqual(['insert into "users" ("name") values ($1) returning "users"."id" as "c0", "users"."name" as "c1", "users"."deleted_at" as "c2"']);
    });

    test("stage() after restore() keeps the restore, and remove() after it stages the removal", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const bob = await repository.withTrashed().findOrFail(2);

            repository.restore(bob);
            repository.stage(bob);
            await database.engine.commit();

            repository.restore(bob);
            repository.remove(bob);
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([
            'update "users" set "deleted_at" = $1 where "users"."id" = $2',
            'update "users" set "deleted_at" = $1 where "users"."id" = $2 and "users"."deleted_at" is null',
        ]);
        expect(database.statements().filter((statement) => statement.text.startsWith("update")).map((statement) => statement.parameters[0]))
            .toEqual([null, COMMIT_TIME]);
    });

    test("restore() and onlyTrashed() are refused on a table without the softDeletes option", async () => {
        const database = bindStoredRows();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            // @ts-expect-error — restore() is a compile error on a table declared without the option
            const restoreFailure = await failureOf(() => repository.restore(note));
            // @ts-expect-error — and so is onlyTrashed()
            const onlyTrashedFailure = await failureOf(() => repository.onlyTrashed());

            expect(restoreFailure).toBeInstanceOf(QueryBuildError);
            expect((restoreFailure as Error).message).toContain("restore() works on retired rows, and table 'notes' declares no softDeletes option");
            expect((onlyTrashedFailure as Error).message).toContain("onlyTrashed() works on retired rows");
        });

        expect(database.writeStatements()).toEqual([]);
    });
});

describe("retired rows the request reached another way", () => {
    test("a retired row a relation loaded with withTrashed() is skipped by find(), unless a withTrashed() view asks", async () => {
        const database = bindStoredRows();
        const userRepository = new UserRepository();
        const postRepository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await postRepository.with(postRepository.relations.author.withTrashed()).findOrFail(2);
            const plainFind = await statementsDuring(database, async () => await userRepository.find(2));
            const viewFind = await statementsDuring(database, async () => expect(await userRepository.withTrashed().find(2)).toBe(post.author));

            expect(plainFind).toHaveLength(1);
            expect(viewFind).toEqual([]);
        });
    });

    test("a retired row a query read with onlyTrashed() is skipped by find()", async () => {
        const database = bindStoredRows();
        const repository = new UserRepository();

        await runInTestRequestScope(async () =>
        {
            const [bob] = await repository.query().onlyTrashed().where(users.id.eq(2)).get();
            const plainFind = await statementsDuring(database, async () => await repository.find(2));

            expect(bob?.name).toBe("bob");
            expect(plainFind).toHaveLength(1);
        });
    });

    test("after a retirement commits, a relation asking withTrashed() attaches the request's own object, its column applied", async () => {
        const database = bindStoredRows();
        const userRepository = new UserRepository();
        const postRepository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const ann = await userRepository.findOrFail(1);

            userRepository.remove(ann);
            await database.engine.commit();

            const post = await postRepository.with(postRepository.relations.author.withTrashed()).findOrFail(1);

            expect(post.author).toBe(ann);
            expect(post.author.deletedAt).toBe(COMMIT_TIME);
        });
    });
});

describe("an aggregate on soft-delete tables", () => {
    test("removing the root retires it and leaves its parts, so a restore brings it back whole", async () => {
        const database = bindStoredRows();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            repository.remove(await repository.findOrFail(7));
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual(['update "orders" set "deleted_at" = $1 where "orders"."id" = $2 and "orders"."deleted_at" is null']);
    });

    test("hardDelete() deletes the parts first, then the root", async () => {
        const database = bindStoredRows();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            repository.hardDelete(await repository.findOrFail(7));
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([
            'delete from "order_lines" where "order_lines"."order_id" = any($1)',
            'delete from "orders" where "orders"."id" = any($1)',
        ]);
    });

    test("a part taken from its owner on a soft-delete part table is retired, not deleted, and stays tracked", async () => {
        const database = bindStoredRows();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(7);
            const [firstLine] = order.getLines();

            order.dropLine(firstLine as OrderLine);
            repository.stage(order);
            await database.engine.commit();

            expect(database.engine.isTracked(firstLine as OrderLine)).toBe(true);
        });

        expect(database.writeStatements()).toEqual(['update "order_lines" set "deleted_at" = $1 where "order_lines"."id" = $2 and "order_lines"."deleted_at" is null']);
    });
});
