import { afterEach, describe, expect, test } from "bun:test";

import { ImmutableColumnChangedError } from "@voltis/modules/Database/Errors/ImmutableColumnChangedError";
import { RepositoryDefinitionError } from "@voltis/modules/Database/Errors/RepositoryDefinitionError";
import { StaleEntityError } from "@voltis/modules/Database/Errors/StaleEntityError";
import { ownsMany } from "@voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "@voltis/modules/Database/Orm/Helpers/parts";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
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
 * How a repository declaring a `versionColumn` keeps a concurrent edit
 * from being overwritten: every UPDATE moves the version on — in SQL,
 * `version + 1`, so it never moves back — a save or a restore requires
 * the version the object was loaded with, and one that affects no row
 * fails with `StaleEntityError` and applies nothing; a retirement takes
 * whatever is there; only commits move the version; an aggregate's root
 * carries it, so a change to its parts alone still writes the root; and
 * a rollback puts the version back.
 */

const posts = table("posts", { id: idPrimaryKey(), title: text(), version: integer().default(1), ...softDeletes() }, { softDeletes: true, versionColumn: true });
const ledgers = table("ledgers", { id: idPrimaryKey(), name: text(), revision: bigint().default("1") }, { versionColumn: "revision" });
const carts = table("carts", { id: idPrimaryKey(), owner: text(), version: integer().default(1) }, { versionColumn: true });
const cartItems = table("cart_items", { id: idPrimaryKey(), cartId: foreignId((): ReferencedColumn => carts.id), sku: text() });
const versionedCartItems = table(
    "versioned_cart_items",
    { id: idPrimaryKey(), cartId: foreignId((): ReferencedColumn => carts.id), sku: text(), version: integer().default(1) },
    { versionColumn: true }
);

class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;
}

class LedgerRepository extends TableRepository<typeof ledgers>
{
    protected readonly table = ledgers;
}

class CartItem extends Entity<number>
{
    private readonly sku: string;

    private constructor(identity: Identity<number>, sku: string)
    {
        super(identity);
        this.sku = sku;
    }

    public static create(sku: string): CartItem
    {
        return new CartItem(Identity.pending(), sku);
    }

    public static reconstitute(id: number, sku: string): CartItem
    {
        return new CartItem(Identity.of(id), sku);
    }

    public getSku(): string
    {
        return this.sku;
    }
}

class Cart extends AggregateRoot<number>
{
    private owner: string;
    private readonly items: CartItem[];

    private constructor(identity: Identity<number>, owner: string, items: CartItem[])
    {
        super(identity);
        this.owner = owner;
        this.items = items;
    }

    public static create(owner: string): Cart
    {
        return new Cart(Identity.pending(), owner, []);
    }

    public static reconstitute(id: number, owner: string, items: CartItem[]): Cart
    {
        return new Cart(Identity.of(id), owner, items);
    }

    public getOwner(): string
    {
        return this.owner;
    }

    public rename(owner: string): void
    {
        this.owner = owner;
    }

    public getItems(): readonly CartItem[]
    {
        return this.items;
    }

    public add(item: CartItem): void
    {
        this.items.push(item);
    }
}

type CartParts = { readonly items: CartItem[] };

class CartRepository extends AggregateRepository<typeof carts, Cart, CartParts>
{
    protected readonly table = carts;

    protected override readonly parts = parts(carts, {
        items: ownsMany(cartItems, {
            via: cartItems.cartId,
            children: (cart: Cart) => cart.getItems(),
            toDomain: (row) => CartItem.reconstitute(row.id, row.sku),
            toRow: (item) => ({ sku: item.getSku() }),
        }),
    });

    protected toDomain(row: InferRow<typeof carts>, cartParts: CartParts): Cart
    {
        return Cart.reconstitute(row.id, row.owner, cartParts.items);
    }

    // The entity never sees its version: the repository keeps it.
    protected toRow(cart: Cart): InferInsert<typeof carts>
    {
        return { owner: cart.getOwner() };
    }
}

/** A cart repository whose mapping hands the version back, which only commits may write. */
class VersionMappingCartRepository extends CartRepository
{
    protected override toRow(cart: Cart): InferInsert<typeof carts>
    {
        return { owner: cart.getOwner(), version: 1 };
    }
}

/** A cart repository whose items keep a version of their own, which their mapping hands back. */
class VersionedItemsCartRepository extends AggregateRepository<typeof carts, Cart, CartParts>
{
    protected readonly table = carts;

    protected override readonly parts = parts(carts, {
        items: ownsMany(versionedCartItems, {
            via: versionedCartItems.cartId,
            children: (cart: Cart) => cart.getItems(),
            toDomain: (row) => CartItem.reconstitute(row.id, row.sku),
            toRow: (item) => ({ sku: item.getSku(), version: 1 }),
        }),
    });

    protected toDomain(row: InferRow<typeof carts>, cartParts: CartParts): Cart
    {
        return Cart.reconstitute(row.id, row.owner, cartParts.items);
    }

    protected toRow(cart: Cart): InferInsert<typeof carts>
    {
        return { owner: cart.getOwner() };
    }
}

const COMMIT_TIME = Instant.fromIso("2026-10-15T12:00:00Z");

const boundDatabases: FakeOrmDatabase[] = [];

function bindStoredRows(): FakeOrmDatabase
{
    Clock.bind(new FrozenClock(COMMIT_TIME));

    const database = FakeOrmDatabase.bind()
        .hold("posts", [{ id: 1, title: "first", version: 3, deleted_at: null }])
        // A plain bigint() reads as the digits of an int8.
        .hold("ledgers", [{ id: 1, name: "main", revision: "41" }])
        .hold("carts", [{ id: 5, owner: "ann", version: 9 }])
        .hold("cart_items", [{ id: 51, cart_id: 5, sku: "A" }]);

    boundDatabases.push(database);

    return database;
}

/** The UPDATE statements, with their parameters, in the order they were sent. */
function updatesOf(database: FakeOrmDatabase): readonly { readonly text: string; readonly parameters: readonly unknown[] }[]
{
    return database.statements()
        .filter((statement) => statement.text.startsWith("update "))
        .map((statement) => ({ text: statement.text, parameters: statement.parameters }));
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

describe("a versioned table repository", () => {
    test("an UPDATE requires the loaded version and moves it on, and the next one requires the version it moved to", async () => {
        const database = bindStoredRows();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);

            post.title = "second";
            repository.stage(post);
            await database.engine.commit();

            expect(post.version).toBe(4);

            post.title = "third";
            repository.stage(post);
            await database.engine.commit();

            expect(post.version).toBe(5);
        });

        expect(updatesOf(database)).toEqual([
            {
                text: 'update "posts" set "title" = $1, "version" = "posts"."version" + $2 where "posts"."id" = $3 and "posts"."version" = $4',
                parameters: ["second", 1, 1, 3],
            },
            {
                text: 'update "posts" set "title" = $1, "version" = "posts"."version" + $2 where "posts"."id" = $3 and "posts"."version" = $4',
                parameters: ["third", 1, 1, 4],
            },
        ]);
    });

    test("an UPDATE that affects no row — saved by someone else since — fails with StaleEntityError, applies nothing, and leaves the write staged", async () => {
        const database = bindStoredRows();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);

            post.title = "second";
            repository.stage(post);
            database.answerNoRowsToNextStatementContaining('update "posts"');

            const failure = await failureOf(async () => await database.engine.commit());

            expect(failure).toBeInstanceOf(StaleEntityError);
            expect((failure as StaleEntityError).versionChecked).toBe(true);
            expect(post.version).toBe(3);

            // Staged still: committing again tries the same write, from the
            // version it loaded.
            await database.engine.commit();
        });

        expect(updatesOf(database).map((update) => update.parameters.at(-1))).toEqual([3, 3]);
    });

    test("a version changed by hand is refused before any SQL: only commits move it", async () => {
        const database = bindStoredRows();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);

            post.version = 99;
            repository.stage(post);

            const failure = await failureOf(async () => await database.engine.commit());

            expect(failure).toBeInstanceOf(ImmutableColumnChangedError);
            expect([(failure as ImmutableColumnChangedError).columnName, (failure as ImmutableColumnChangedError).columnKind]).toEqual(["version", "version"]);
        });

        expect(updatesOf(database)).toEqual([]);
    });

    test("a retirement moves the version on unchecked — a removal takes whatever is there", async () => {
        const database = bindStoredRows();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);

            repository.remove(post);
            await database.engine.commit();

            expect(post.version).toBe(4);
        });

        expect(updatesOf(database)).toEqual([{
            text: 'update "posts" set "deleted_at" = $1, "version" = "posts"."version" + $2 where "posts"."id" = $3 and "posts"."deleted_at" is null',
            parameters: [COMMIT_TIME, 1, 1],
        }]);
    });

    test("a retirement that matches no live row moves no version and is no StaleEntityError: the version stays as loaded", async () => {
        const database = bindStoredRows().answerNoRowsToNextStatementContaining('update "posts"');
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);

            repository.remove(post);
            await database.engine.commit();

            expect(post.version).toBe(3);
            expect(post.deletedAt).toBeNull();
        });

        expect(updatesOf(database)).toEqual([{
            text: 'update "posts" set "deleted_at" = $1, "version" = "posts"."version" + $2 where "posts"."id" = $3 and "posts"."deleted_at" is null',
            parameters: [COMMIT_TIME, 1, 1],
        }]);
    });

    test("an INSERT leaves the version to its default", async () => {
        const database = bindStoredRows();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ title: "new" }));
            await database.engine.commit();
        });

        expect(database.writeStatements()[0]).toStartWith('insert into "posts" ("title") values ($1)');
    });

    test("a new row holding a value in its version column is refused before any SQL, whatever the value, null included", async () => {
        for (const heldVersion of [99, 1, null])
        {
            const database = bindStoredRows();
            const repository = new PostRepository();

            await runInTestRequestScope(async () =>
            {
                repository.stage(repository.make({ title: "new", version: heldVersion } as never));

                const failure = await failureOf(async () => await database.engine.commit());

                expect(failure).toBeInstanceOf(ImmutableColumnChangedError);
                expect((failure as ImmutableColumnChangedError).message).toContain(
                    "a row of table 'posts': it is new, and holds a value in its version column 'version'. A new row " +
                    "takes its version from the column's default"
                );
                expect([
                    (failure as ImmutableColumnChangedError).columnName,
                    (failure as ImmutableColumnChangedError).columnKind,
                    (failure as ImmutableColumnChangedError).isNewObject,
                ]).toEqual(["version", "version", true]);
            });

            expect(database.writeStatements()).toEqual([]);
        }
    });

    test("the column refused is the one the table names as its version, under its property name", async () => {
        const database = bindStoredRows();
        const repository = new LedgerRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ name: "imported", revision: "7" } as never));

            const failure = await failureOf(async () => await database.engine.commit());

            expect([(failure as ImmutableColumnChangedError).columnName, (failure as ImmutableColumnChangedError).isNewObject]).toEqual(["revision", true]);
        });

        expect(database.writeStatements()).toEqual([]);
    });

    test("an inserted object holds the version its INSERT's RETURNING hands back, and its next UPDATE requires it", async () => {
        const database = bindStoredRows();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const madePost = repository.make({ title: "new" });

            // The fake fills no column default, so the version the
            // server's default gives the row, 1, is scripted into the
            // INSERT's answer.
            database.reshapeAnswerToNextStatementContaining('insert into "posts"', (answer) => ({
                ...answer,
                rows: answer.rows.map((row) => ({ ...row, c2: 1 })),
            }));
            repository.stage(madePost);
            await database.engine.commit();

            const post = repository.persisted(madePost);

            expect(post.version).toBe(1);

            post.title = "renamed";
            repository.stage(post);
            await database.engine.commit();

            expect(post.version).toBe(2);
        });

        expect(updatesOf(database)).toEqual([{
            text: 'update "posts" set "title" = $1, "version" = "posts"."version" + $2 where "posts"."id" = $3 and "posts"."version" = $4',
            parameters: ["renamed", 1, 101, 1],
        }]);
    });

    test("a DELETE of a versioned row is unchecked, by hardDelete() and by remove() on a table without soft deletes: a removal takes whatever is there", async () => {
        const database = bindStoredRows();
        const postRepository = new PostRepository();
        const ledgerRepository = new LedgerRepository();

        await runInTestRequestScope(async () =>
        {
            postRepository.hardDelete(await postRepository.findOrFail(1));
            ledgerRepository.remove(await ledgerRepository.findOrFail(1));
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([
            'delete from "posts" where "posts"."id" = any($1)',
            'delete from "ledgers" where "ledgers"."id" = any($1)',
        ]);
    });

    test("an int8 version read as digits counts on in digits", async () => {
        const database = bindStoredRows();
        const repository = new LedgerRepository();

        await runInTestRequestScope(async () =>
        {
            const ledger = await repository.findOrFail(1);

            ledger.name = "renamed";
            repository.stage(ledger);
            await database.engine.commit();

            expect(ledger.revision).toBe("42");
        });

        expect(updatesOf(database)[0]?.parameters).toEqual(["renamed", 1, 1, "41"]);
    });

    test.each([
        ["NULL", null],
        // A numeric column arrives as a string too: digits alone count.
        ["a decimal read as a string", "1.5"],
    ])("a version the database holds %s in is refused before any SQL, naming the repository", async (_case, storedVersion) => {
        const database = bindStoredRows();
        const repository = new PostRepository();

        database.hold("posts", [{ id: 2, title: "drifted", version: storedVersion, deleted_at: null }]);

        await runInTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(2);

            post.title = "edited";
            repository.stage(post);

            const failure = await failureOf(async () => await database.engine.commit());

            expect(failure).toBeInstanceOf(RepositoryDefinitionError);
            expect((failure as RepositoryDefinitionError).repositoryName).toBe("PostRepository");
            expect((failure as Error).message).toContain("its table's versionColumn 'version' holds no integer");
        });

        expect(updatesOf(database)).toEqual([]);
    });

    test("a rollback that undoes the UPDATE puts the version back, so the next save requires the loaded one again", async () => {
        const database = bindStoredRows();
        const repository = new PostRepository();

        await runInTestRequestScope(async () =>
        {
            const post = await repository.findOrFail(1);
            const rolledBack = new Error("the work after the save failed");

            await failureOf(async () => await database.engine.transactional(async () =>
            {
                post.title = "second";
                repository.stage(post);
                await database.engine.commit();

                throw rolledBack;
            }));

            expect(post.version).toBe(3);

            repository.stage(post);
            await database.engine.commit();
        });

        expect(updatesOf(database).map((update) => update.parameters.at(-1))).toEqual([3, 3]);
    });
});

describe("a versioned aggregate repository", () => {
    test("a root UPDATE requires the version the repository loaded, which the entity never sees", async () => {
        const database = bindStoredRows();
        const repository = new CartRepository();

        await runInTestRequestScope(async () =>
        {
            const cart = await repository.findOrFail(5);

            cart.rename("bob");
            repository.stage(cart);
            await database.engine.commit();

            cart.rename("cat");
            repository.stage(cart);
            await database.engine.commit();
        });

        expect(updatesOf(database).map((update) => [update.text, update.parameters])).toEqual([
            ['update "carts" set "owner" = $1, "version" = "carts"."version" + $2 where "carts"."id" = $3 and "carts"."version" = $4', ["bob", 1, 5, 9]],
            ['update "carts" set "owner" = $1, "version" = "carts"."version" + $2 where "carts"."id" = $3 and "carts"."version" = $4', ["cat", 1, 5, 10]],
        ]);
    });

    test("a change to the parts alone still writes the root, version-only, so two edits of one aggregate conflict", async () => {
        const database = bindStoredRows();
        const repository = new CartRepository();

        await runInTestRequestScope(async () =>
        {
            const cart = await repository.findOrFail(5);

            cart.add(CartItem.create("B"));
            repository.stage(cart);
            await database.engine.commit();
        });

        expect(updatesOf(database)).toEqual([{
            text: 'update "carts" set "version" = "carts"."version" + $1 where "carts"."id" = $2 and "carts"."version" = $3',
            parameters: [1, 5, 9],
        }]);
    });

    test("a commit that renamed the root and added a part, rolled back with its transaction, is written whole by the next one, requiring the version that was loaded", async () => {
        const database = bindStoredRows();
        const repository = new CartRepository();

        await runInTestRequestScope(async () =>
        {
            const cart = await repository.findOrFail(5);

            await failureOf(async () => await database.engine.transactional(async () =>
            {
                cart.rename("bob");
                cart.add(CartItem.create("B"));
                repository.stage(cart);
                await database.engine.commit();

                throw new Error("the work after the commit fails, so its transaction rolls back");
            }));

            // The root's one record took both the UPDATE's snapshot and the
            // new list of parts; the rollback gives back the record it was
            // loaded with, so both changes are changes again.
            repository.stage(cart);
            await database.engine.commit();
        });

        const ownerUpdate = 'update "carts" set "owner" = $1, "version" = "carts"."version" + $2 where "carts"."id" = $3 and "carts"."version" = $4';

        expect(updatesOf(database)).toEqual([
            { text: ownerUpdate, parameters: ["bob", 1, 5, 9] },
            { text: ownerUpdate, parameters: ["bob", 1, 5, 9] },
        ]);
        expect(database.insertedRowsSoFar().filter((inserted) => inserted.tableName === "cart_items")).toHaveLength(2);
    });

    test("a new aggregate whose toRow() hands back a version is refused the same way, naming its entity", async () => {
        const database = bindStoredRows();
        const repository = new VersionMappingCartRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(Cart.create("bob"));

            const failure = await failureOf(async () => await database.engine.commit());

            expect(failure).toBeInstanceOf(ImmutableColumnChangedError);
            expect([
                (failure as ImmutableColumnChangedError).entityName,
                (failure as ImmutableColumnChangedError).columnName,
                (failure as ImmutableColumnChangedError).isNewObject,
            ]).toEqual(["Cart", "version", true]);
        });

        expect(database.writeStatements()).toEqual([]);
    });

    test("a new part whose own table keeps a version, handed one by its toRow(), is refused the same way, naming its table", async () => {
        const database = bindStoredRows();
        const repository = new VersionedItemsCartRepository();

        await runInTestRequestScope(async () =>
        {
            const cart = await repository.findOrFail(5);
            cart.add(CartItem.create("B"));
            repository.stage(cart);

            const failure = await failureOf(async () => await database.engine.commit());

            expect(failure).toBeInstanceOf(ImmutableColumnChangedError);
            expect([
                (failure as ImmutableColumnChangedError).tableName,
                (failure as ImmutableColumnChangedError).columnName,
                (failure as ImmutableColumnChangedError).isNewObject,
            ]).toEqual(["versioned_cart_items", "version", true]);
        });

        expect(database.writeStatements()).toEqual([]);
    });

    test("an unchanged aggregate writes nothing, so its version stays", async () => {
        const database = bindStoredRows();
        const repository = new CartRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(await repository.findOrFail(5));
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
    });
});
