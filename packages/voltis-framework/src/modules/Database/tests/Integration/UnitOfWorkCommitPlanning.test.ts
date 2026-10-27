import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { CommitSpansConnectionsError } from "@voltis/modules/Database/Errors/CommitSpansConnectionsError";
import { ImmutableColumnChangedError } from "@voltis/modules/Database/Errors/ImmutableColumnChangedError";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { WriteOrderCycleError } from "@voltis/modules/Database/Errors/WriteOrderCycleError";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import { ConstraintDeferrability } from "@voltis/modules/Database/Types/ConstraintDeferrability";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { EntityIdentityNotAssignedError } from "@voltis/modules/Domain/Errors/EntityIdentityNotAssignedError";
import { Identity } from "@voltis/modules/Domain/Identity";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * How a commit is planned, seen from outside: a tracked row's UPDATE
 * writes only what changed and an unchanged row writes nothing; a key,
 * a generated column or an `undefined` cell that could never be written
 * is refused before any SQL; the values written are the ones planned,
 * whatever the object does while the commit runs; one commit writes
 * through one connection, a table naming none going through the default
 * one; an aggregate's `toRow()` runs when the commit is planned; the
 * writes go out in their write order; one scope's commits take turns,
 * each planning what is staged when its turn comes; and an object whose
 * row a commit of the request deleted is refused, naming the deletion,
 * where its key cannot be inserted again, and is new again where the
 * application assigns its key.
 */

const articles = table("articles", {
    id: idPrimaryKey(),
    title: text(),
    body: text(),
    meta: jsonb<{ labels: string[] }>(),
    wordCount: integer().generatedAs(() => "0" as never),
});
const memberships = table(
    "memberships",
    { teamId: integer(), userId: integer(), role: text() },
    { primaryKey: ["teamId", "userId"] }
);
const codes = table("codes", { code: text().primaryKey(), label: text() });
const ledgers = table("ledgers", { id: bigint().primaryKey(), entry: text() });
const archivedNotes = table("archived_notes", { id: idPrimaryKey(), body: text() }, { connection: "archive" });
const namedNotes = table("named_notes", { id: idPrimaryKey(), body: text() }, { connection: "primary" });
const notes = table("notes", { id: idPrimaryKey(), body: text() });
const customers = table("customers", { id: idPrimaryKey(), name: text() });
const purchases = table("purchases", { id: idPrimaryKey(), customerId: foreignId((): ReferencedColumn => customers.id), reference: text() });
const hens = table("hens", { id: idPrimaryKey(), firstEggId: foreignId((): ReferencedColumn => eggs.id).nullable() });
const eggs = table("eggs", { id: idPrimaryKey(), henId: foreignId((): ReferencedColumn => hens.id) });
const drafts = table("drafts", {
    id: idPrimaryKey(),
    reviewId: foreignId((): ReferencedColumn => reviews.id, { deferrable: ConstraintDeferrability.InitiallyDeferred }).nullable(),
});
const reviews = table("reviews", { id: idPrimaryKey(), draftId: foreignId((): ReferencedColumn => drafts.id) });
const badges = table("badges", { id: uuid().primaryKey(), label: text() });

class ArticleRepository extends TableRepository<typeof articles>
{
    protected readonly table = articles;
}

class MembershipRepository extends TableRepository<typeof memberships>
{
    protected readonly table = memberships;
}

class CodeRepository extends TableRepository<typeof codes>
{
    protected readonly table = codes;
}

class LedgerRepository extends TableRepository<typeof ledgers>
{
    protected readonly table = ledgers;
}

class ArchivedNoteRepository extends TableRepository<typeof archivedNotes>
{
    protected readonly table = archivedNotes;
}

class NamedNoteRepository extends TableRepository<typeof namedNotes>
{
    protected readonly table = namedNotes;
}

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

class HenRepository extends TableRepository<typeof hens>
{
    protected readonly table = hens;
}

class EggRepository extends TableRepository<typeof eggs>
{
    protected readonly table = eggs;
}

class DraftRepository extends TableRepository<typeof drafts>
{
    protected readonly table = drafts;
}

class ReviewRepository extends TableRepository<typeof reviews>
{
    protected readonly table = reviews;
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
        throw new Error("No purchase is read back in this suite.");
    }

    protected toRow(purchase: Purchase): InferInsert<typeof purchases>
    {
        return { customerId: purchase.getCustomer().getId(), reference: purchase.getReference() };
    }
}

const boundDatabases: FakeOrmDatabase[] = [];

/** A fresh fake per case: article 1, a membership, a text key spelled "null", and a ledger keyed by int8 digits. */
function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind()
        .hold("articles", [{ id: 1, title: "Draft", body: "As loaded", meta: { labels: ["draft"] }, word_count: 2 }])
        .hold("memberships", [{ team_id: 7, user_id: 1, role: "owner" }])
        .hold("codes", [{ code: "null", label: "a key spelled null" }])
        .hold("ledgers", [{ id: "5", entry: "opening balance" }]);

    boundDatabases.push(database);

    return database;
}

/** The unit of work a scope's store holds, to read what it recorded. */
function unitOfWorkStateIn(store: RequestScopedInstanceStore): UnitOfWorkState
{
    const state = store.get(UnitOfWorkState.STORE_KEY);

    if ((state instanceof UnitOfWorkState) === false)
    {
        throw new Error("The scope's unit of work has not been used yet.");
    }

    return state;
}

/** Every statement a case sent after its reads: the writes, and any transaction around them. */
function writesAndTransactionsOf(database: FakeOrmDatabase): readonly string[]
{
    return database.statements()
        .map((statement) => statement.text)
        .filter((statementText) => statementText.startsWith("select ") === false);
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("what a commit writes for a tracked row", () => {
    test("an UPDATE sets only the columns that changed, the row found by the key it was loaded with", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            article.title = "Edited";
            repository.stage(article);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual(['update "articles" set "title" = $1 where "articles"."id" = $2']);
        expect(database.statements().at(-1)?.parameters).toEqual(["Edited", 1]);
    });

    test("a row staged unchanged writes nothing: no statement, not even a transaction", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(await repository.findOrFail(1));
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("a row changed and changed back writes nothing", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            article.title = "Edited";
            article.meta.labels.push("published");
            article.title = "Draft";
            article.meta.labels.pop();
            repository.stage(article);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual([]);
    });
});

describe("a key a row carries that its table does not declare never reaches SQL", () => {
    // A table repository hands out the row itself, writable, so input
    // spread onto one can carry any key a client sent. A commit writes the
    // declared columns alone, read by their property names, so another key
    // is never written, whatever it is called: a column's SQL spelling
    // (`word_count`, where the property is `wordCount`) included. The keys
    // reach the rows here past the types, as spread input does: make()
    // refuses them only at compile time.

    test("a new row's INSERT sends its declared columns alone", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({
                title: "New",
                body: "Kept",
                meta: { labels: [] },
                isAdmin: true,
                word_count: 999,
            } as never));
            await database.engine.commit();
        });

        const insert = database.statements().find((statement) => statement.text.startsWith("insert "));

        expect(insert?.text.split(" values ")[0]).toBe('insert into "articles" ("title", "body", "meta")');
        expect(insert?.parameters).toEqual(["New", "Kept", "{\"labels\":[]}"]);
    });

    test("a loaded row given such a key has nothing to write, so the commit sends no statement", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            Object.assign(article, { isAdmin: true, word_count: 999 });
            repository.stage(article);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("beside a real change, the UPDATE writes the change alone", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            Object.assign(article, { title: "Edited", isAdmin: true, word_count: 999 });
            repository.stage(article);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual(['update "articles" set "title" = $1 where "articles"."id" = $2']);
        expect(database.statements().at(-1)?.parameters).toEqual(["Edited", 1]);
    });
});

describe("a change no UPDATE could write is refused before any SQL", () => {
    test.each<[string, (database: FakeOrmDatabase) => Promise<unknown>, string, string]>([
        [
            "a cell of a composite key changed",
            async () =>
            {
                const repository = new MembershipRepository();
                const membership = await repository.findOrFail({ teamId: 7, userId: 1 });

                membership.userId = 2;
                repository.stage(membership);

                return membership;
            },
            "memberships",
            "userId",
        ],
        [
            "a key emptied to null",
            async () =>
            {
                const repository = new ArticleRepository();
                const article = await repository.findOrFail(1) as unknown as Record<string, unknown>;

                article["id"] = null;
                repository.stage(article as never);

                return article;
            },
            "articles",
            "id",
        ],
        [
            "a key the object no longer holds",
            async () =>
            {
                const repository = new ArticleRepository();
                const article = await repository.findOrFail(1) as unknown as Record<string, unknown>;

                delete article["id"];
                repository.stage(article as never);

                return article;
            },
            "articles",
            "id",
        ],
        [
            "a text key spelled 'null' emptied to SQL NULL, which reads the same as text",
            async () =>
            {
                const repository = new CodeRepository();
                const code = await repository.findOrFail("null") as unknown as Record<string, unknown>;

                code["code"] = null;
                repository.stage(code as never);

                return code;
            },
            "codes",
            "code",
        ],
    ])("%s is refused as a changed primary-key column", async (_description, changeKey, tableName, columnName) => {
        const database = bindDatabase();

        const refusal = await runInTestRequestScope(async () =>
        {
            await changeKey(database);

            return await FailureCapture.rejection(async () => await database.engine.commit(), ImmutableColumnChangedError);
        });

        expect([refusal.columnKind, refusal.tableName, refusal.columnName, refusal.entityName]).toEqual(["primary-key", tableName, columnName, null]);
        expect(refusal.message).toContain(`its primary-key column '${columnName}' changed since it was loaded`);
        expect(refusal.message).toContain("A key decides which row an UPDATE lands on, so it never changes");
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("a key read as a string and held as a number of the same value is unchanged: nothing is refused, and the UPDATE finds the row by the key as loaded", async () => {
        const database = bindDatabase();
        const repository = new LedgerRepository();

        await runInTestRequestScope(async () =>
        {
            const ledger = await repository.findOrFail("5") as unknown as Record<string, unknown>;

            ledger["id"] = 5;
            repository.stage(ledger as never);
            await database.engine.commit();

            ledger["entry"] = "corrected balance";
            repository.stage(ledger as never);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual(['update "ledgers" set "entry" = $1 where "ledgers"."id" = $2']);
        expect(database.statements().at(-1)?.parameters).toEqual(["corrected balance", "5"]);
    });

    test("a key re-spelled another way the server reads, leading zeros on an integer, is the same key: nothing is refused, and the UPDATE finds the row by the key as loaded", async () => {
        const database = bindDatabase();
        const repository = new LedgerRepository();

        await runInTestRequestScope(async () =>
        {
            const ledger = await repository.findOrFail("5");

            ledger.id = "005";
            ledger.entry = "corrected balance";
            repository.stage(ledger);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual(['update "ledgers" set "entry" = $1 where "ledgers"."id" = $2']);
        expect(database.statements().at(-1)?.parameters).toEqual(["corrected balance", "5"]);
    });

    test("an entity holding its id spelled another way the server reads keeps that spelling, is tracked under the form its INSERT returned, and its next commit updates that row rather than refusing a changed key", async () => {
        const database = bindDatabase();
        const repository = new BadgeRepository();
        const storedId = "f0eebc99-9c0b-4ef8-bb6d-6bb9bd380a16";

        await runInTestRequestScope(async () =>
        {
            const badge = Badge.create(storedId.toUpperCase(), "first");

            repository.stage(badge);
            // The server hands the key back as it stores it.
            database.reshapeAnswerToNextStatementContaining('insert into "badges"', (answer) => ({
                ...answer,
                rows: answer.rows.map((row) => ({ ...row, c0: storedId })),
            }));
            await database.engine.commit();

            expect(badge.getId()).toBe(storedId.toUpperCase());
            expect(await repository.find(storedId)).toBe(badge);

            badge.relabel("second");
            repository.stage(badge);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database).at(-1)).toBe('update "badges" set "label" = $1 where "badges"."id" = $2');
        expect(database.statements().at(-1)?.parameters).toEqual(["second", storedId]);
    });

    test("a generated column changed is refused, since the database computes it", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1) as unknown as Record<string, unknown>;

            article["wordCount"] = 99;
            repository.stage(article as never);

            return await FailureCapture.rejection(async () => await database.engine.commit(), ImmutableColumnChangedError);
        });

        expect([refusal.columnKind, refusal.columnName]).toEqual(["generated", "wordCount"]);
        expect(refusal.message).toContain("The database computes a generated column, so the application never writes it: leave it as loaded.");
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });
});

describe("undefined is never a value", () => {
    test("a new row holding undefined in a column is refused, pointing at leaving it out or null", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ title: "New", body: undefined as never, meta: { labels: [] } }));

            return await FailureCapture.rejection(async () => await database.engine.commit(), QueryBuildError);
        });

        expect(refusal.message).toContain("commit() found column 'body' of a row of table 'articles' undefined, and undefined is never a value");
        expect(refusal.message).toContain("leave the property out to let the column take its default, or set it to null for SQL NULL");
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test.each<[string, (article: Record<string, unknown>) => void]>([
        ["set to undefined", (article) => { article["body"] = undefined; }],
        ["deleted, so the object no longer holds a column its row has", (article) => { delete article["body"]; }],
    ])("a loaded row's column %s is refused, pointing at null", async (_description, emptyBody) => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1) as unknown as Record<string, unknown>;

            emptyBody(article);
            repository.stage(article as never);

            return await FailureCapture.rejection(async () => await database.engine.commit(), QueryBuildError);
        });

        expect(refusal.message).toContain("commit() found column 'body' of a row of table 'articles' undefined, and undefined is never a value: set it to null for SQL NULL");
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });
});

describe("the values a commit writes are the ones it planned", () => {
    test("an edit made while the commit's UPDATE runs is not written, and the next commit writes it", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            article.title = "Edited";
            repository.stage(article);
            database.whileAnsweringNextStatementContaining('update "articles"', () =>
            {
                article.title = "Edited while the commit ran";
                article.meta.labels.push("mid-commit");
            });
            await database.engine.commit();

            repository.stage(article);
            await database.engine.commit();
        });

        const updates = database.statements().filter((statement) => statement.text.startsWith('update "articles"'));

        expect(updates.map((update) => [update.text, update.parameters])).toEqual([
            ['update "articles" set "title" = $1 where "articles"."id" = $2', ["Edited", 1]],
            [
                'update "articles" set "title" = $1, "meta" = $2::jsonb where "articles"."id" = $3',
                ["Edited while the commit ran", JSON.stringify({ labels: ["draft", "mid-commit"] }), 1],
            ],
        ]);
    });
});

describe("one commit writes through one connection", () => {
    test("rows made for tables on two connections are refused before any SQL", async () => {
        const database = bindDatabase();
        const archived = new ArchivedNoteRepository();
        const current = new NoteRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            archived.stage(archived.make({ body: "Archived" }));
            current.stage(current.make({ body: "Current" }));

            return await FailureCapture.rejection(async () => await database.engine.commit(), CommitSpansConnectionsError);
        });

        expect([refusal.reason, refusal.connectionNames]).toEqual(["staged-writes", ["archive", "primary"]]);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("a table naming no connection goes through the default one, so it commits beside a table naming the default by name, in one transaction", async () => {
        const database = bindDatabase();
        const named = new NamedNoteRepository();
        const current = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            named.stage(named.make({ body: "Named" }));
            current.stage(current.make({ body: "Current" }));
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database).map((statementText) => statementText.split(" (")[0])).toEqual([
            "begin",
            'insert into "named_notes"',
            'insert into "notes"',
            "commit",
        ]);
    });
});

describe("an aggregate's toRow() runs when the commit is planned", () => {
    test("a root whose toRow() reads a new entity's id, not assigned yet, fails with EntityIdentityNotAssignedError before any SQL", async () => {
        const database = bindDatabase();
        const purchaseRepository = new PurchaseRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            purchaseRepository.stage(Purchase.create(Customer.create("Ann"), "P-1"));

            return await FailureCapture.rejection(async () => await database.engine.commit(), EntityIdentityNotAssignedError);
        });

        expect(refusal.entityName).toBe("Customer");
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("committing the entity first gives it its id, and the root's commit then sends it", async () => {
        const database = bindDatabase();
        const customerRepository = new CustomerRepository();
        const purchaseRepository = new PurchaseRepository();

        await runInTestRequestScope(async () =>
        {
            const customer = Customer.create("Ann");

            customerRepository.stage(customer);
            await database.engine.commit();
            purchaseRepository.stage(Purchase.create(customer, "P-1"));
            await database.engine.commit();
        });

        const [, purchaseInsert] = database.insertedRowsSoFar();

        expect(purchaseInsert?.tableName).toBe("purchases");
        expect(purchaseInsert?.cells.get("customer_id")).toBe(101);
    });
});

describe("a commit's writes go out in their write order", () => {
    test("rows made for tables whose foreign keys form a cycle are refused before any SQL, naming the cycle", async () => {
        const database = bindDatabase();
        const henRepository = new HenRepository();
        const eggRepository = new EggRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            eggRepository.stage(eggRepository.make({ henId: 1 }));
            henRepository.stage(henRepository.make({ firstEggId: null }));

            return await FailureCapture.rejection(async () => await database.engine.commit(), WriteOrderCycleError);
        });

        expect(refusal.tableNames).toEqual(["eggs", "hens"]);
        expect(writesAndTransactionsOf(database)).toEqual([]);
    });

    test("the refusal's other remedy holds: two commits inside one transactional() each write one of the tables, so neither has a cycle to order", async () => {
        const database = bindDatabase();
        const henRepository = new HenRepository();
        const eggRepository = new EggRepository();

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                const hen = henRepository.make({ firstEggId: null });

                henRepository.stage(hen);
                await database.engine.commit();
                eggRepository.stage(eggRepository.make({ henId: henRepository.persisted(hen).id }));
                await database.engine.commit();
            });
        });

        const statementsSent = writesAndTransactionsOf(database);

        expect(statementsSent.at(0)).toBe("begin");
        expect(statementsSent.at(-1)).toBe("commit");
        expect(database.insertedRowsSoFar().map((inserted) => inserted.tableName)).toEqual(["hens", "eggs"]);
    });

    test("with one of the keys checked at COMMIT, the rows go out in order in one transaction, the other key's table first", async () => {
        const database = bindDatabase();
        const draftRepository = new DraftRepository();
        const reviewRepository = new ReviewRepository();

        await runInTestRequestScope(async () =>
        {
            reviewRepository.stage(reviewRepository.make({ draftId: 1 }));
            draftRepository.stage(draftRepository.make({ reviewId: null }));
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database).map((statementText) => statementText.split(" (")[0])).toEqual([
            "begin",
            'insert into "drafts"',
            'insert into "reviews"',
            "commit",
        ]);
    });
});

describe("one scope's commits take turns", () => {
    test("two commits called back to back run in the order called, the second planning what was staged by the time its turn came", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "first" }));
            const firstCommit = database.engine.commit();
            repository.stage(repository.make({ body: "second" }));
            const secondCommit = database.engine.commit();
            repository.stage(repository.make({ body: "staged before the second's turn" }));

            await Promise.all([firstCommit, secondCommit]);
        });

        expect(database.insertedRowsSoFar().map((inserted) => inserted.cells.get("body"))).toEqual([
            "first",
            "second",
            "staged before the second's turn",
        ]);
        expect(writesAndTransactionsOf(database).map((statementText) => statementText.split(" (")[0])).toEqual([
            'insert into "notes"',
            "begin",
            'insert into "notes"',
            'insert into "notes"',
            "commit",
        ]);
    });

    test("a failed commit does not stop the next one, and its failure reaches its own caller alone", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const failure = new Error("The first commit's INSERT failed.");

        database.failNextStatementContaining('insert into "notes"', failure);

        const outcomes = await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "first" }));
            const firstCommit = database.engine.commit();
            repository.stage(repository.make({ body: "second" }));
            const secondCommit = database.engine.commit();

            return [
                await firstCommit.then(() => "committed", (rejection: unknown) => rejection),
                await secondCommit.then(() => "committed", (rejection: unknown) => rejection),
            ];
        });

        expect(outcomes).toEqual([failure, "committed"]);
        // The first commit's row stayed staged when it failed, so the next
        // commit, planned at its turn, writes it beside its own.
        expect(database.insertedRowsSoFar().map((inserted) => inserted.cells.get("body"))).toEqual(["first", "second"]);
    });

    test("a row staged while a commit's statement runs waits for the next commit", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        const afterFirstCommit = await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "first" }));
            database.whileAnsweringNextStatementContaining('insert into "notes"', () =>
            {
                repository.stage(repository.make({ body: "staged mid-commit" }));
            });
            await database.engine.commit();

            const insertedByFirst = database.insertedRowsSoFar().map((inserted) => inserted.cells.get("body"));

            await database.engine.commit();

            return insertedByFirst;
        });

        expect(afterFirstCommit).toEqual(["first"]);
        expect(database.insertedRowsSoFar().map((inserted) => inserted.cells.get("body"))).toEqual(["first", "staged mid-commit"]);
    });
});

describe("an object whose row a commit of this request deleted", () => {
    test.each<["stage" | "remove" | "hardDelete"]>([["stage"], ["remove"], ["hardDelete"]])(
        "on a table whose key the database generates, %s() refuses it as deleted-by-commit, before any SQL",
        async (verb) => {
            const database = bindDatabase();
            const repository = new ArticleRepository();

            const refusal = await runInTestRequestScope(async () =>
            {
                const article = await repository.findOrFail(1);

                repository.remove(article);
                await database.engine.commit();

                return FailureCapture.thrown(() => repository[verb](article), UntrackedRowError);
            });

            expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["deleted-by-commit", "articles", null]);
            expect(refusal.message).toBe(
                "The unit of work no longer holds a row of table 'articles': a commit of this request deleted its stored " +
                "row, so it has no stored columns or version to read, and no row to change. To store its values again, " +
                "create a new object. On a table whose key the application assigns, staging this one again also inserts " +
                "its row again; a key the database generated cannot be inserted again."
            );
            expect(writesAndTransactionsOf(database)).toEqual(['delete from "articles" where "articles"."id" = any($1)']);
        }
    );

    test.each<[string, (repository: ArticleRepository, article: { title: string }) => void]>([
        ["an edit", (repository, article) =>
        {
            article.title = "Edited while the deletion ran";
            repository.stage(article as never);
        }],
        ["a hard delete", (repository, article) => repository.hardDelete(article as never)],
    ])("%s staged while an earlier commit deletes the row is refused as deleted-by-commit when its own commit is planned, before any SQL", async (_description, stageMidCommit) => {
        const database = bindDatabase();
        const repository = new ArticleRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            repository.remove(article);
            database.whileAnsweringNextStatementContaining('delete from "articles"', () =>
            {
                stageMidCommit(repository, article);
            });
            await database.engine.commit();

            return await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
        });

        expect(refusal.reason).toBe("deleted-by-commit");
        expect(writesAndTransactionsOf(database)).toEqual(['delete from "articles" where "articles"."id" = any($1)']);
    });

    test("a deletion its transaction rolls back is withdrawn with it: the object is tracked again, and no deletion stays recorded for it", async () => {
        const database = bindDatabase();
        const repository = new ArticleRepository();
        const store = new RequestScopedInstanceStore();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            const failure = await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                repository.remove(article);
                await database.engine.commit();

                expect(unitOfWorkStateIn(store).wasDeletedByCommit(article)).toBe(true);

                throw new Error("The work after the deletion failed, so its transaction rolls back.");
            }), Error);

            expect(failure.message).toBe("The work after the deletion failed, so its transaction rolls back.");

            expect(database.engine.isTracked(article)).toBe(true);
            expect(unitOfWorkStateIn(store).wasDeletedByCommit(article)).toBe(false);
        }, { store: store });
    });

    test("on a table whose key the application assigns, it is new again: stage() inserts its row again under the same key, and no deletion stays recorded for it", async () => {
        const database = bindDatabase();
        const repository = new LedgerRepository();
        const store = new RequestScopedInstanceStore();

        await runInTestRequestScope(async () =>
        {
            const ledger = await repository.findOrFail("5");

            repository.remove(ledger);
            await database.engine.commit();

            expect(unitOfWorkStateIn(store).wasDeletedByCommit(ledger)).toBe(true);

            repository.stage(ledger);
            await database.engine.commit();

            expect(repository.persisted(ledger)).toBe(ledger);
            expect(unitOfWorkStateIn(store).wasDeletedByCommit(ledger)).toBe(false);
        }, { store: store });

        expect(writesAndTransactionsOf(database)).toEqual([
            'delete from "ledgers" where "ledgers"."id" = any($1)',
            'insert into "ledgers" ("id", "entry") values ($1, $2) returning "ledgers"."id" as "c0", "ledgers"."entry" as "c1"',
        ]);
        expect(database.statements().at(-1)?.parameters).toEqual(["5", "opening balance"]);
    });

    test("on a table whose key the application assigns, removing it again does nothing, at the call or when a commit plans it: nothing is stored to remove", async () => {
        const database = bindDatabase();
        const repository = new LedgerRepository();

        await runInTestRequestScope(async () =>
        {
            const ledger = await repository.findOrFail("5");

            repository.remove(ledger);
            database.whileAnsweringNextStatementContaining('delete from "ledgers"', () =>
            {
                repository.hardDelete(ledger);
            });
            await database.engine.commit();
            await database.engine.commit();

            repository.remove(ledger);
            repository.hardDelete(ledger);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual(['delete from "ledgers" where "ledgers"."id" = any($1)']);
    });

    test("an insert again that its transaction rolls back leaves the deletion recorded, so persisted() names it", async () => {
        const database = bindDatabase();
        const repository = new LedgerRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const ledger = await repository.findOrFail("5");

            repository.remove(ledger);
            await database.engine.commit();

            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                repository.stage(ledger);
                await database.engine.commit();

                throw new Error("The work after the insert failed, so its transaction rolls back.");
            }));

            return FailureCapture.thrown(() => repository.persisted(ledger), UntrackedRowError);
        });

        expect(refusal.reason).toBe("deleted-by-commit");
    });
});
