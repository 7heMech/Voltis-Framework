import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestOwnedObjectError } from "@voltis/modules/Database/Errors/RequestOwnedObjectError";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { RepositoryDefinitionError } from "@voltis/modules/Database/Errors/RepositoryDefinitionError";
import { StaleEntityError } from "@voltis/modules/Database/Errors/StaleEntityError";
import { UnitOfWorkUnavailableError } from "@voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { belongsTo } from "@voltis/modules/Database/Orm/Helpers/belongsTo";
import { ownsMany } from "@voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "@voltis/modules/Database/Orm/Helpers/parts";
import { relations } from "@voltis/modules/Database/Orm/Helpers/relations";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Entity } from "@voltis/modules/Domain/Entity";
import { Identity } from "@voltis/modules/Domain/Identity";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * How a versioned repository carries an object's version to a caller
 * and back. A commit checks only the version its own request loaded, so
 * a change a caller asks for after seeing the object earlier — in a
 * form, say — needs the version they saw: `versionOf()` hands it out, as
 * decimal digits, on both tiers, and `expectVersion()` refuses an object
 * at another version before any SQL, with `StaleEntityError`. The
 * caller's version comes from outside the process, so it is checked to
 * be an integer a version column can hold before the two are compared.
 *
 * The fake answers every UPDATE with one affected row, so these cases
 * pin what the unit of work records and refuses; the live smoke checks
 * the round trip against Postgres.
 */

const articles = table("articles", { id: idPrimaryKey(), title: text(), version: integer().default(1) }, { versionColumn: true });
const ledgers = table("ledgers", { id: idPrimaryKey(), name: text(), revision: bigint().default("1") }, { versionColumn: "revision" });
const notes = table("notes", { id: idPrimaryKey(), body: text() });
const authors = table("authors", { id: idPrimaryKey(), name: text(), version: integer().default(1) }, { versionColumn: true });
const books = table("books", { id: idPrimaryKey(), title: text(), authorId: foreignId((): ReferencedColumn => authors.id) });
const carts = table("carts", { id: idPrimaryKey(), owner: text(), version: integer().default(1) }, { versionColumn: true });
const cartItems = table("cart_items", { id: idPrimaryKey(), cartId: foreignId((): ReferencedColumn => carts.id), sku: text() });

class ArticleRepository extends TableRepository<typeof articles>
{
    protected readonly table = articles;
}

class LedgerRepository extends TableRepository<typeof ledgers>
{
    protected readonly table = ledgers;
}

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

class AuthorRepository extends TableRepository<typeof authors>
{
    protected readonly table = authors;
}

class BookRepository extends TableRepository<typeof books>
{
    protected readonly table = books;

    public readonly relations = relations(books, {
        author: belongsTo(authors, books.authorId),
    });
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
    private readonly owner: string;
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

/** The carts table read as plain rows: a second mapping over the aggregate's table. */
class CartRowRepository extends TableRepository<typeof carts>
{
    protected readonly table = carts;
}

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

const boundDatabases: FakeOrmDatabase[] = [];

function bindStoredRows(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind()
        .hold("articles", [{ id: 1, title: "first", version: 4 }])
        // A plain bigint() reads as the digits of an int8.
        .hold("ledgers", [{ id: 1, name: "main", revision: "41" }])
        .hold("notes", [{ id: 1, body: "a note" }])
        .hold("authors", [{ id: 3, name: "ann", version: 6 }])
        .hold("books", [{ id: 1, title: "a book", author_id: 3 }])
        .hold("carts", [{ id: 5, owner: "ann", version: 9 }])
        .hold("cart_items", [{ id: 51, cart_id: 5, sku: "A" }]);

    boundDatabases.push(database);

    return database;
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

/** The statements sent while `work` ran. */
async function statementsDuring(database: FakeOrmDatabase, work: () => Promise<unknown> | unknown): Promise<readonly string[]>
{
    const statementsBefore = database.statements().length;

    await work();

    return database.statements().slice(statementsBefore).map((statement) => statement.text);
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("versionOf()", () => {
    test("hands out the version the request loaded, as decimal digits, and the one each commit moves it to", async () => {
        const database = bindStoredRows();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            expect(repository.versionOf(article)).toBe("4");

            article.title = "renamed";
            repository.stage(article);
            await database.engine.commit();

            expect(repository.versionOf(article)).toBe("5");
        });
    });

    test("gives an aggregate the version its entities never see, moved on by a change to its parts alone", async () => {
        const database = bindStoredRows();
        const repository = new CartRepository();

        await runInTestRequestScope(async () =>
        {
            const cart = await repository.findOrFail(5);

            expect(repository.versionOf(cart)).toBe("9");

            cart.add(CartItem.create("B"));
            repository.stage(cart);
            await database.engine.commit();

            expect(repository.versionOf(cart)).toBe("10");
        });
    });

    test("writes an int8 version as the digits it arrives as", async () => {
        bindStoredRows();
        const repository = new LedgerRepository();

        await runInTestRequestScope(async () =>
        {
            expect(repository.versionOf(await repository.findOrFail(1))).toBe("41");
        });
    });

    test("reads the version recorded at load, not a version changed by hand on the row", async () => {
        bindStoredRows();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            article.version = 99;

            expect(repository.versionOf(article)).toBe("4");
        });
    });

    test("goes back to the loaded version when a rollback undoes the commit that moved it", async () => {
        const database = bindStoredRows();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);
            const useCaseFailure = new Error("the use case failed after its commit");

            // The failure is compared, so an assertion failing inside the
            // work cannot pass as the work's own failure.
            const failure = await failureOf(async () => await database.engine.transactional(async () =>
            {
                article.title = "renamed";
                repository.stage(article);
                await database.engine.commit();

                expect(repository.versionOf(article)).toBe("5");

                throw useCaseFailure;
            }));

            expect(failure).toBe(useCaseFailure);
            expect(repository.versionOf(article)).toBe("4");
        });
    });

    test("reads the version of a row a relation loaded, through the row's own repository", async () => {
        bindStoredRows();
        const bookRepository = new BookRepository();
        const authorRepository = new AuthorRepository();

        await runInTestRequestScope(async () =>
        {
            const book = await bookRepository.with(bookRepository.relations.author).findOrFail(1);

            expect(book.author === null ? null : authorRepository.versionOf(book.author)).toBe("6");
        });
    });

    test("refuses a version column the database holds no integer in, naming the repository", async () => {
        const database = bindStoredRows();
        const repository = new ArticleRepository();

        database.hold("articles", [{ id: 2, title: "drifted", version: null }]);

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(2);
            const refusal = await failureOf(() => repository.versionOf(article));

            expect(refusal).toBeInstanceOf(RepositoryDefinitionError);
            expect((refusal as RepositoryDefinitionError).repositoryName).toBe("ArticleRepository");
            expect((refusal as Error).message).toContain("its table's versionColumn 'version' holds no integer for a row of table 'articles'");
        });
    });
});

describe("expectVersion()", () => {
    test.each([
        ["a number", 4],
        ["a bigint", 4n],
        ["its digits", "4"],
        ["its digits with a leading zero", "04"],
    ] as const)("passes the version the request loaded, given as %s, sending no SQL, and the save that follows still checks it", async (_case, expectedVersion) => {
        const database = bindStoredRows();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            expect(await statementsDuring(database, () => repository.expectVersion(article, expectedVersion))).toEqual([]);

            article.title = "renamed";
            repository.stage(article);
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([
            'update "articles" set "title" = $1, "version" = "articles"."version" + $2 where "articles"."id" = $3 and "articles"."version" = $4',
        ]);
    });

    test("passes an int8 version given as a number", async () => {
        bindStoredRows();
        const repository = new LedgerRepository();

        await runInTestRequestScope(async () =>
        {
            const ledger = await repository.findOrFail(1);

            expect(() => repository.expectVersion(ledger, 41)).not.toThrow();
        });
    });

    test("refuses an object at another version with StaleEntityError, before any SQL, naming it but neither version", async () => {
        const database = bindStoredRows();
        const repository = new CartRepository();

        await runInTestRequestScope(async () =>
        {
            const cart = await repository.findOrFail(5);
            let refusal: unknown = null;

            expect(await statementsDuring(database, async () => { refusal = await failureOf(() => repository.expectVersion(cart, 987654)); })).toEqual([]);
            expect(refusal).toBeInstanceOf(StaleEntityError);

            const stale = refusal as StaleEntityError;

            expect([stale.reason, stale.versionChecked, stale.tableName, stale.entityName]).toEqual(["expected-version-mismatch", true, "carts", "Cart"]);
            expect(stale.message).toContain("The caller expected another version of an entity of class 'Cart' (table 'carts') than the one this request holds");
            // Neither the caller's version nor the stored one: the message carries no digit at all.
            expect(stale.message).not.toMatch(/\d/);
        });
    });

    test("compares with the version the request holds now, so after its own commit the loaded one no longer matches", async () => {
        const database = bindStoredRows();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            article.title = "renamed";
            repository.stage(article);
            await database.engine.commit();

            expect((await failureOf(() => repository.expectVersion(article, 4)) as StaleEntityError | null)?.reason).toBe("expected-version-mismatch");
            expect(() => repository.expectVersion(article, 5)).not.toThrow();
        });
    });

    test.each([
        ["a fraction", 4.5, "a number that is not a safe integer"],
        ["NaN", Number.NaN, "a number that is not a safe integer"],
        ["the largest safe integer, whose next version is not one", Number.MAX_SAFE_INTEGER, "the largest safe integer, whose next version would not be exact"],
        ["a decimal string", "4.0", "a string that is not the decimal digits of an integer in the range of an int8"],
        ["an empty string", "", "a string that is not the decimal digits of an integer in the range of an int8"],
        ["digits with a space", " 4", "a string that is not the decimal digits of an integer in the range of an int8"],
        ["digits with a plus sign", "+4", "a string that is not the decimal digits of an integer in the range of an int8"],
        ["an exponent", "4e0", "a string that is not the decimal digits of an integer in the range of an int8"],
        ["words", "four", "a string that is not the decimal digits of an integer in the range of an int8"],
        ["digits past the int8 range", "9223372036854775808", "a string that is not the decimal digits of an integer in the range of an int8"],
        ["twenty digits", "1".repeat(20), "a string that is not the decimal digits of an integer in the range of an int8"],
        ["a bigint past the int8 range", 2n ** 63n, "a bigint outside the range of an int8"],
        ["null", null, "null"],
        ["undefined", undefined, "undefined"],
        ["a boolean", true, "a boolean"],
        ["an object", { version: 4 }, "an object"],
    ] as const)("refuses %s as the caller's version with QueryBuildError, saying its kind and never echoing it", async (_case, expectedVersion, expectedKind) => {
        const database = bindStoredRows();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);
            let refusal: unknown = null;

            expect(await statementsDuring(database, async () =>
            {
                refusal = await failureOf(() => repository.expectVersion(article, expectedVersion as never));
            })).toEqual([]);
            expect(refusal).toBeInstanceOf(QueryBuildError);
            expect((refusal as Error).message).toContain(
                `expectVersion() takes the version the caller saw as an integer — a number, a bigint, or its decimal digits — in the range of an int8, and was given ${expectedKind}.`
            );
        });
    });

    test("never echoes a malformed version, even one shaped to look like part of the message", async () => {
        bindStoredRows();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);
            const refusal = await failureOf(() => repository.expectVersion(article, "version-secret-7"));

            expect((refusal as Error).message).not.toContain("version-secret-7");
        });
    });

    test("refuses a malformed version from the input check, not the comparison, even for an object at another version", async () => {
        bindStoredRows();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            expect(await failureOf(() => repository.expectVersion(article, "five"))).toBeInstanceOf(QueryBuildError);
        });
    });
});

describe("what versionOf() and expectVersion() refuse, before any SQL", () => {
    test("a table without the versionColumn option, with QueryBuildError naming the table", async () => {
        bindStoredRows();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            // @ts-expect-error — versionOf() is a compile error on a table declared without the option
            const versionOfFailure = await failureOf(() => repository.versionOf(note));
            // @ts-expect-error — and so is expectVersion()
            const expectVersionFailure = await failureOf(() => repository.expectVersion(note, 1));

            for (const refusal of [versionOfFailure, expectVersionFailure])
            {
                expect(refusal).toBeInstanceOf(QueryBuildError);
                expect((refusal as Error).message).toContain("reads the version a versioned table's rows hold, and table 'notes' declares no versionColumn option, so its rows hold none");
            }

            expect((versionOfFailure as Error).message).toContain("versionOf()");
            expect((expectVersionFailure as Error).message).toContain("expectVersion()");
        });
    });

    test("a new row before the commit that inserts it, and a new aggregate, with UntrackedRowError: not-tracked", async () => {
        bindStoredRows();
        const articleRepository = new ArticleRepository();
        const cartRepository = new CartRepository();

        await runInTestRequestScope(async () =>
        {
            const draft = articleRepository.make({ title: "draft" });
            const cart = Cart.create("bob");

            articleRepository.stage(draft);
            cartRepository.stage(cart);

            const rowRefusal = await failureOf(() => articleRepository.versionOf(draft as never));
            const entityRefusal = await failureOf(() => cartRepository.expectVersion(cart, 1));

            expect(rowRefusal).toBeInstanceOf(UntrackedRowError);
            expect([(rowRefusal as UntrackedRowError).reason, (rowRefusal as UntrackedRowError).entityName]).toEqual(["not-tracked", null]);
            expect((rowRefusal as Error).message).toContain("The unit of work holds no record of a row of table 'articles' in this request");
            expect([(entityRefusal as UntrackedRowError).reason, (entityRefusal as UntrackedRowError).entityName]).toEqual(["not-tracked", "Cart"]);
        });
    });

    test("an object whose row a commit of this request deleted, with UntrackedRowError: deleted-by-commit", async () => {
        const database = bindStoredRows();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            repository.hardDelete(article);
            await database.engine.commit();

            const refusal = await failureOf(() => repository.versionOf(article));

            expect((refusal as UntrackedRowError | null)?.reason).toBe("deleted-by-commit");
            expect((refusal as Error).message).toContain("a commit of this request deleted its stored row, so it has no stored columns or version to read");
        });
    });

    test("a row read outside any request scope and brought into one, which the unit of work never tracked", async () => {
        bindStoredRows();
        const repository = new ArticleRepository();
        const untrackedArticle = await repository.findOrFail(1);

        await runInTestRequestScope(async () =>
        {
            expect((await failureOf(() => repository.versionOf(untrackedArticle)) as UntrackedRowError | null)?.reason).toBe("not-tracked");
        });
    });

    test("an object another request loaded, with its own RequestOwnedObjectError (other-request)", async () => {
        bindStoredRows();
        const repository = new ArticleRepository();
        const otherRequestsArticle = await runInTestRequestScope(async () => await repository.findOrFail(1));

        await runInTestRequestScope(async () =>
        {
            expect((await failureOf(() => repository.expectVersion(otherRequestsArticle, 4)) as RequestOwnedObjectError | null)?.reason).toBe("other-request");
        });
    });

    test("an object this request holds as a row of another table, with UntrackedRowError: other-table, naming both tables", async () => {
        bindStoredRows();
        const articleRepository = new ArticleRepository();
        const authorRepository = new AuthorRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await articleRepository.findOrFail(1);
            const versionRefusal = await failureOf(() => authorRepository.versionOf(article as never)) as UntrackedRowError | null;
            const expectRefusal = await failureOf(() => authorRepository.expectVersion(article as never, 1)) as UntrackedRowError | null;

            expect([versionRefusal?.reason, versionRefusal?.tableName, versionRefusal?.otherTableName]).toEqual(["other-table", "authors", "articles"]);
            expect([expectRefusal?.reason, expectRefusal?.tableName, expectRefusal?.otherTableName]).toEqual(["other-table", "authors", "articles"]);
        });
    });

    test("a row made for another table, before its commit, with UntrackedRowError: other-table, rather than as one the request holds no record of", async () => {
        bindStoredRows();
        const articleRepository = new ArticleRepository();
        const authorRepository = new AuthorRepository();

        await runInTestRequestScope(async () =>
        {
            const madeArticle = articleRepository.make({ title: "Not committed" });
            const versionRefusal = await failureOf(() => authorRepository.versionOf(madeArticle as never)) as UntrackedRowError | null;
            const expectRefusal = await failureOf(() => authorRepository.expectVersion(madeArticle as never, 1)) as UntrackedRowError | null;

            expect([versionRefusal?.reason, versionRefusal?.otherTableName]).toEqual(["other-table", "articles"]);
            expect([expectRefusal?.reason, expectRefusal?.otherTableName]).toEqual(["other-table", "articles"]);
        });
    });

    test("through an aggregate repository, a row made for another table, with UntrackedRowError: other-table, and one made for its own table, with tracked-elsewhere, each named as a row", async () => {
        bindStoredRows();
        const articleRepository = new ArticleRepository();
        const cartRowRepository = new CartRowRepository();
        const cartRepository = new CartRepository();

        await runInTestRequestScope(async () =>
        {
            const madeArticle = articleRepository.make({ title: "Not a cart" });
            const madeCartRow = cartRowRepository.make({ owner: "bob" });
            const refusals = [
                await failureOf(() => cartRepository.versionOf(madeArticle as never)),
                await failureOf(() => cartRepository.expectVersion(madeArticle as never, 1)),
                await failureOf(() => cartRepository.versionOf(madeCartRow as never)),
                await failureOf(() => cartRepository.expectVersion(madeCartRow as never, 1)),
            ] as readonly (UntrackedRowError | null)[];

            expect(refusals.map((refusal) => [refusal?.reason, refusal?.tableName, refusal?.otherTableName, refusal?.entityName])).toEqual([
                ["other-table", "carts", "articles", null],
                ["other-table", "carts", "articles", null],
                ["tracked-elsewhere", "carts", null, null],
                ["tracked-elsewhere", "carts", null, null],
            ]);
        });
    });

    test("an entity staged for another table before its commit, and a row whose row a commit of this request deleted from another table, with UntrackedRowError: other-table", async () => {
        const database = bindStoredRows();
        const articleRepository = new ArticleRepository();
        const authorRepository = new AuthorRepository();
        const cartRepository = new CartRepository();

        await runInTestRequestScope(async () =>
        {
            const cart = Cart.create("bob");

            cartRepository.stage(cart);

            const stagedRefusal = await failureOf(() => articleRepository.versionOf(cart as never)) as UntrackedRowError | null;

            cartRepository.unstage(cart);

            const article = await articleRepository.findOrFail(1);

            articleRepository.hardDelete(article);
            await database.engine.commit();

            const deletedRefusal = await failureOf(() => authorRepository.expectVersion(article as never, 4)) as UntrackedRowError | null;

            expect([stagedRefusal?.reason, stagedRefusal?.tableName, stagedRefusal?.otherTableName, stagedRefusal?.entityName])
                .toEqual(["other-table", "articles", "carts", "Cart"]);
            expect([deletedRefusal?.reason, deletedRefusal?.tableName, deletedRefusal?.otherTableName]).toEqual(["other-table", "authors", "articles"]);
        });
    });

    test("a call outside any request scope, with UnitOfWorkUnavailableError: no-scope, naming the call", async () => {
        bindStoredRows();
        const repository = new ArticleRepository();
        const article = await repository.findOrFail(1);

        const versionRefusal = await failureOf(() => repository.versionOf(article));
        const expectRefusal = await failureOf(() => repository.expectVersion(article, 4));

        expect([(versionRefusal as UnitOfWorkUnavailableError).reason, (versionRefusal as UnitOfWorkUnavailableError).operation]).toEqual(["no-scope", "versionOf()"]);
        expect([(expectRefusal as UnitOfWorkUnavailableError).reason, (expectRefusal as UnitOfWorkUnavailableError).operation]).toEqual(["no-scope", "expectVersion()"]);
    });

    test("a call after its request scope has ended, with UnitOfWorkUnavailableError: scope-ended", async () => {
        bindStoredRows();
        const repository = new ArticleRepository();
        const store = new RequestScopedInstanceStore();
        const article = await runInTestRequestScope(async () => await repository.findOrFail(1), { store: store });

        store.dispose({ outcome: "completed" });

        await runInTestRequestScope(async () =>
        {
            expect((await failureOf(() => repository.versionOf(article)) as UnitOfWorkUnavailableError | null)?.reason).toBe("scope-ended");
        }, { store: store });
    });
});
