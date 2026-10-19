import { afterEach, describe, expect, test } from "bun:test";

import { ownsMany } from "@voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "@voltis/modules/Database/Orm/Helpers/parts";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamps } from "@voltis/modules/Database/Schema/Helpers/timestamps";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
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
 * How a repository declaring `timestamps` stamps them, from the
 * framework clock, once per commit: an INSERT stamps the creation and
 * update times, an UPDATE that changes something the update time, and
 * an unchanged object nothing; a time the object sets itself keeps its
 * value; the object form names other columns; and an aggregate whose
 * parts alone changed stamps its root.
 */

const articles = table("articles", { id: idPrimaryKey(), title: text(), ...timestamps() });
const events = table("events", {
    id: idPrimaryKey(),
    name: text(),
    publishedAt: timestamptz(3).nullable(),
    editedAt: timestamptz(3).nullable(),
});
const baskets = table("baskets", { id: idPrimaryKey(), owner: text(), ...timestamps() });
const drafts = table("drafts", { id: idPrimaryKey(), title: text(), ...timestamps(), ...softDeletes() }, { softDeletes: true });
const basketItems = table("basket_items", { id: idPrimaryKey(), basketId: foreignId((): ReferencedColumn => baskets.id), sku: text() });

class ArticleRepository extends TableRepository<typeof articles>
{
    protected readonly table = articles;
    protected override readonly timestamps = true;
}

class DraftRepository extends TableRepository<typeof drafts>
{
    protected readonly table = drafts;
    protected override readonly timestamps = true;
}

class EventRepository extends TableRepository<typeof events>
{
    protected readonly table = events;
    protected override readonly timestamps = { createdAt: events.publishedAt, updatedAt: events.editedAt };
}

class BasketItem extends Entity<number>
{
    private readonly sku: string;

    private constructor(identity: Identity<number>, sku: string)
    {
        super(identity);
        this.sku = sku;
    }

    public static create(sku: string): BasketItem
    {
        return new BasketItem(Identity.pending(), sku);
    }

    public static reconstitute(id: number, sku: string): BasketItem
    {
        return new BasketItem(Identity.of(id), sku);
    }

    public getSku(): string
    {
        return this.sku;
    }
}

class Basket extends AggregateRoot<number>
{
    private readonly owner: string;
    private readonly items: BasketItem[];

    private constructor(identity: Identity<number>, owner: string, items: BasketItem[])
    {
        super(identity);
        this.owner = owner;
        this.items = items;
    }

    public static create(owner: string): Basket
    {
        return new Basket(Identity.pending(), owner, []);
    }

    public static reconstitute(id: number, owner: string, items: BasketItem[]): Basket
    {
        return new Basket(Identity.of(id), owner, items);
    }

    public getOwner(): string
    {
        return this.owner;
    }

    public getItems(): readonly BasketItem[]
    {
        return this.items;
    }

    public add(item: BasketItem): void
    {
        this.items.push(item);
    }
}

type BasketParts = { readonly items: BasketItem[] };

class BasketRepository extends AggregateRepository<typeof baskets, Basket, BasketParts>
{
    protected readonly table = baskets;
    protected override readonly timestamps = true;

    protected override readonly parts = parts(baskets, {
        items: ownsMany(basketItems, {
            via: basketItems.basketId,
            children: (basket: Basket) => basket.getItems(),
            toDomain: (row) => BasketItem.reconstitute(row.id, row.sku),
            toRow: (item) => ({ sku: item.getSku() }),
        }),
    });

    protected toDomain(row: InferRow<typeof baskets>, basketParts: BasketParts): Basket
    {
        return Basket.reconstitute(row.id, row.owner, basketParts.items);
    }

    // The entity models no times: the repository stamps them.
    protected toRow(basket: Basket): InferInsert<typeof baskets>
    {
        return { owner: basket.getOwner() };
    }
}

/** The time every commit in these cases stamps, read from the frozen clock. */
const COMMIT_TIME = Instant.fromIso("2026-10-15T12:00:00Z");

/**
 * A clock that moves on a second at every reading, so a commit that read
 * it more than once would stamp more than one time.
 */
class SteppingClock extends FrozenClock
{
    private readingCount: number = 0;

    public override now(): Instant
    {
        const reading = COMMIT_TIME.plus({ seconds: this.readingCount });

        this.readingCount += 1;

        return reading;
    }
}

/** A time already stored, which a case checks a stamp did not overwrite. */
const STORED_TIME = Instant.fromIso("2026-01-01T00:00:00Z");

const boundDatabases: FakeOrmDatabase[] = [];

function bindStoredRows(): FakeOrmDatabase
{
    Clock.bind(new FrozenClock(COMMIT_TIME));

    const database = FakeOrmDatabase.bind()
        .hold("articles", [{ id: 1, title: "first", created_at: STORED_TIME, updated_at: STORED_TIME }])
        .hold("events", [{ id: 1, name: "launch", published_at: null, edited_at: null }])
        .hold("drafts", [{ id: 1, title: "untitled", created_at: STORED_TIME, updated_at: STORED_TIME, deleted_at: null }])
        .hold("baskets", [{ id: 5, owner: "ann", created_at: STORED_TIME, updated_at: STORED_TIME }])
        .hold("basket_items", [{ id: 51, basket_id: 5, sku: "A" }]);

    boundDatabases.push(database);

    return database;
}

/** The parameters of the first statement whose text starts with `verb`. */
function parametersOf(database: FakeOrmDatabase, verb: "insert" | "update"): readonly unknown[] | undefined
{
    return database.statements().find((statement) => statement.text.startsWith(verb))?.parameters;
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }

    resetBoundClock();
});

describe("a table repository declaring timestamps", () => {
    test("an INSERT stamps the creation and update times from the framework clock", async () => {
        const database = bindStoredRows();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = repository.make({ title: "second" });

            repository.stage(article);
            await database.engine.commit();
        });

        expect(database.writeStatements()[0]).toStartWith('insert into "articles" ("title", "created_at", "updated_at") values ($1, $2, $3)');
        expect(parametersOf(database, "insert")).toEqual(["second", COMMIT_TIME, COMMIT_TIME]);
    });

    test("a time the new row sets itself keeps its value, and only the other is stamped", async () => {
        const database = bindStoredRows();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ title: "imported", createdAt: STORED_TIME }));
            await database.engine.commit();
        });

        expect(parametersOf(database, "insert")).toEqual(["imported", STORED_TIME, COMMIT_TIME]);
    });

    test("an UPDATE that changes something stamps the update time, which the row takes, and leaves the creation time", async () => {
        const database = bindStoredRows();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            article.title = "renamed";
            repository.stage(article);
            await database.engine.commit();

            expect([article.createdAt, article.updatedAt]).toEqual([STORED_TIME, COMMIT_TIME]);
        });

        expect(database.writeStatements()).toEqual(['update "articles" set "title" = $1, "updated_at" = $2 where "articles"."id" = $3']);
        expect(parametersOf(database, "update")).toEqual(["renamed", COMMIT_TIME, 1]);
    });

    test("a retirement stamps the update time beside the soft-delete column, both at the commit's time, which the row takes", async () => {
        const database = bindStoredRows();
        const repository = new DraftRepository();

        await runInTestRequestScope(async () =>
        {
            const draft = await repository.findOrFail(1);

            repository.remove(draft);
            await database.engine.commit();

            expect([draft.createdAt, draft.updatedAt, draft.deletedAt]).toEqual([STORED_TIME, COMMIT_TIME, COMMIT_TIME]);
        });

        expect(database.writeStatements()).toEqual(['update "drafts" set "deleted_at" = $1, "updated_at" = $2 where "drafts"."id" = $3']);
        expect(parametersOf(database, "update")).toEqual([COMMIT_TIME, COMMIT_TIME, 1]);
    });

    test("an unchanged object writes nothing, so it is never stamped", async () => {
        const database = bindStoredRows();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(await repository.findOrFail(1));
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
    });

    test("an update time the object changed itself keeps its value", async () => {
        const database = bindStoredRows();
        const repository = new ArticleRepository();
        const chosenTime = Instant.fromIso("2026-06-01T00:00:00Z");

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            article.title = "backdated";
            article.updatedAt = chosenTime;
            repository.stage(article);
            await database.engine.commit();
        });

        expect(parametersOf(database, "update")).toEqual(["backdated", chosenTime, 1]);
    });

    test("the object form stamps the two columns it names", async () => {
        const database = bindStoredRows();
        const repository = new EventRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ name: "opening" }));

            const launch = await repository.findOrFail(1);

            launch.name = "relaunch";
            repository.stage(launch);
            await database.engine.commit();
        });

        expect(database.writeStatements()[0]).toStartWith('insert into "events" ("name", "published_at", "edited_at")');
        expect(database.writeStatements()[1]).toBe('update "events" set "name" = $1, "edited_at" = $2 where "events"."id" = $3');
    });

    test("every write of one commit stamps the one time it read from the clock", async () => {
        const database = bindStoredRows();
        const repository = new ArticleRepository();

        await runInTestRequestScope(async () =>
        {
            const article = await repository.findOrFail(1);

            repository.stage(repository.make({ title: "second" }));
            article.title = "renamed";
            repository.stage(article);

            Clock.bind(new SteppingClock(COMMIT_TIME));
            await database.engine.commit();
        });

        const stampedTimes = database.statements()
            .filter((statement) => /^(insert|update)/.test(statement.text))
            .flatMap((statement) => statement.parameters.filter((parameter) => parameter instanceof Instant));

        expect(stampedTimes).toEqual([COMMIT_TIME, COMMIT_TIME, COMMIT_TIME]);
    });
});

describe("an aggregate repository declaring timestamps", () => {
    test("an INSERT of a new root stamps both times, its mapping returning neither", async () => {
        const database = bindStoredRows();
        const repository = new BasketRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(Basket.create("bob"));
            await database.engine.commit();
        });

        expect(parametersOf(database, "insert")).toEqual(["bob", COMMIT_TIME, COMMIT_TIME]);
    });

    test("a root whose parts alone changed is written with its update time, since the aggregate changed", async () => {
        const database = bindStoredRows();
        const repository = new BasketRepository();

        await runInTestRequestScope(async () =>
        {
            const basket = await repository.findOrFail(5);

            basket.add(BasketItem.create("B"));
            repository.stage(basket);
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([
            'insert into "basket_items" ("sku", "basket_id") values ($1, $2) returning "basket_items"."id" as "c0", "basket_items"."basket_id" as "c1", "basket_items"."sku" as "c2"',
            'update "baskets" set "updated_at" = $1 where "baskets"."id" = $2',
        ]);
    });

    test("a root whose parts did not change, and whose own columns did not either, writes nothing", async () => {
        const database = bindStoredRows();
        const repository = new BasketRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(await repository.findOrFail(5));
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
    });
});
