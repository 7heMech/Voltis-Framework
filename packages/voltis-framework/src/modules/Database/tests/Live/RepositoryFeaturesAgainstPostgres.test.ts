import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { StaleEntityError } from "@voltis/modules/Database/Errors/StaleEntityError";
import { ownsMany } from "@voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "@voltis/modules/Database/Orm/Helpers/parts";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { citext } from "@voltis/modules/Database/Schema/Helpers/citext";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { json } from "@voltis/modules/Database/Schema/Helpers/json";
import { numeric } from "@voltis/modules/Database/Schema/Helpers/numeric";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamps } from "@voltis/modules/Database/Schema/Helpers/timestamps";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { resetBoundClock } from "@voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Entity } from "@voltis/modules/Domain/Entity";
import { Identity } from "@voltis/modules/Domain/Identity";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { backendStates, waitForValue } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { LiveUnitOfWork } from "@voltis/modules/Testing/Internal/Database/LiveUnitOfWork";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { DriverConnection } from "@voltis/modules/Database/Drivers/DriverConnection";
import type { LiveManagerOptions } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";

/**
 * The repositories' table options and upserts against a real PostgreSQL
 * server: the version a save requires and moves on, in an UPDATE and in
 * an upsert's ON CONFLICT arm; times stamped by a commit and read back
 * as the same instants; a change to an aggregate's parts moving its
 * root's version; requests that race — a stale save rolled back whole,
 * an unchecked retirement over another request's save, two upserts
 * meeting another session's INSERT of their key; an upsert rolled back
 * with its transaction; `serial()` keys, an int8 version past the
 * numbers' safe range, and the `versionOf()` / `expectVersion()` round
 * trip; and `updateOrCreate()`'s guard, which writes only a value whose
 * text differs from the row's.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "repo_features" });

const articles = table("voltis_live_feature_articles", {
    id: idPrimaryKey(),
    title: text(),
    version: integer().default(1),
    ...timestamps(),
    ...softDeletes(),
}, { timestamps: true, versionColumn: true, softDeletes: true });
const subscribers = table("voltis_live_feature_subscribers", {
    id: idPrimaryKey(),
    email: text().unique(),
    name: text(),
    version: integer().default(1),
    ...timestamps(),
}, { timestamps: true, versionColumn: true });
const carts = table("voltis_live_feature_carts", { id: idPrimaryKey(), owner: text(), version: integer().default(1) }, { versionColumn: true });
const cartItems = table("voltis_live_feature_cart_items", {
    id: idPrimaryKey(),
    cartId: foreignId((): ReferencedColumn => carts.id),
    sku: text(),
});
const tallies = table("voltis_live_feature_tallies", { id: serial().primaryKey(), label: text(), version: integer().default(1) }, { versionColumn: true });
const ledgers = table("voltis_live_feature_ledgers", { id: idPrimaryKey(), name: text(), revision: bigint().default("1") }, { versionColumn: "revision" });
const topics = table("voltis_live_feature_topics", {
    id: idPrimaryKey(),
    slug: text().unique(),
    title: text().nullable(),
    settings: json<{ theme: string }>().nullable(),
    handle: citext().nullable(),
    price: numeric().nullable(),
    secret: text().encrypted().nullable(),
    version: integer().default(1),
    ...timestamps(),
}, { timestamps: true, versionColumn: true });

class ArticleRepository extends TableRepository<typeof articles>
{
    protected readonly table = articles;
}

class SubscriberRepository extends TableRepository<typeof subscribers>
{
    protected readonly table = subscribers;
}

class TallyRepository extends TableRepository<typeof tallies>
{
    protected readonly table = tallies;
}

class LedgerRepository extends TableRepository<typeof ledgers>
{
    protected readonly table = ledgers;
}

class TopicRepository extends TableRepository<typeof topics>
{
    protected readonly table = topics;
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

/** The unique constraint a table declares over one column, which the DDL creates under the same name. */
function declaredUniqueConstraintName(definition: { readonly name: string; readonly uniqueConstraints: readonly { readonly name: string }[] }): string
{
    const [uniqueConstraint] = definition.uniqueConstraints;

    if (uniqueConstraint === undefined)
    {
        throw new Error(`expected '${definition.name}' to declare a unique constraint, but it declares none`);
    }

    return uniqueConstraint.name;
}

/** The times the frozen clock stands at. */
const STORED_TIME = Instant.fromIso("2026-01-01T00:00:00Z");
const FIRST_TIME = Instant.fromIso("2026-10-23T09:00:01Z");
const SECOND_TIME = Instant.fromIso("2026-10-23T09:00:02Z");

const TABLE_NAMES = [
    "voltis_live_feature_articles",
    "voltis_live_feature_subscribers",
    "voltis_live_feature_carts",
    "voltis_live_feature_cart_items",
    "voltis_live_feature_tallies",
    "voltis_live_feature_ledgers",
    "voltis_live_feature_topics",
] as const;

const boundUnitsOfWork: LiveUnitOfWork[] = [];
const rivalSessions: DriverConnection[] = [];

/** A unit of work under the case's own application name, released after the case. */
function bindUnitOfWork(applicationName: string, options: Partial<LiveManagerOptions> = {}): LiveUnitOfWork
{
    const unitOfWork = LiveUnitOfWork.bind(harness, { applicationName: applicationName, withEncryption: false, ...options });

    boundUnitsOfWork.push(unitOfWork);

    return unitOfWork;
}

/** The first row of an admin query, or a failure naming the query that found none. */
async function onlyRow(sqlText: string, parameters: readonly unknown[] = []): Promise<Record<string, unknown>>
{
    const result = await harness.adminExecute(sqlText, parameters as never);
    const [row] = result.rows;

    if (row === undefined)
    {
        throw new Error(`expected a row from '${sqlText}', but none came back`);
    }

    return row;
}

/** An article stored at version 1 and `STORED_TIME`, through the admin connection; its id. */
async function storedArticleId(title: string): Promise<number>
{
    return Number((await onlyRow(
        "insert into voltis_live_feature_articles (title, created_at, updated_at) values ($1, $2, $2) returning id",
        [title, STORED_TIME]
    ))["id"]);
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw(`
        create extension if not exists citext schema public;
        create table voltis_live_feature_articles (
            id bigint generated always as identity primary key,
            title text not null,
            version integer not null default 1,
            created_at timestamptz(3) not null default now(),
            updated_at timestamptz(3) not null default now(),
            deleted_at timestamptz(3)
        );
        create table voltis_live_feature_subscribers (
            id bigint generated always as identity primary key,
            email text not null,
            name text not null,
            version integer not null default 1,
            created_at timestamptz(3) not null default now(),
            updated_at timestamptz(3) not null default now(),
            constraint ${declaredUniqueConstraintName(subscribers.$definition)} unique (email)
        );
        create table voltis_live_feature_carts (id bigint generated always as identity primary key, owner text not null, version integer not null default 1);
        create table voltis_live_feature_cart_items (
            id bigint generated always as identity primary key,
            cart_id bigint not null references voltis_live_feature_carts (id),
            sku text not null
        );
        create table voltis_live_feature_tallies (id serial primary key, label text not null, version integer not null default 1);
        create table voltis_live_feature_ledgers (id bigint generated always as identity primary key, name text not null, revision bigint not null default 1);
        create table voltis_live_feature_topics (
            id bigint generated always as identity primary key,
            slug text not null,
            title text,
            settings json,
            handle citext,
            price numeric,
            -- An encrypted column stores a token, so its SQL type is text.
            secret text,
            version integer not null default 1,
            created_at timestamptz(3) not null default now(),
            updated_at timestamptz(3) not null default now(),
            constraint ${declaredUniqueConstraintName(topics.$definition)} unique (slug)
        );
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw(`truncate ${TABLE_NAMES.join(", ")} restart identity`);
});

afterEach(async () => {
    for (const rival of rivalSessions.splice(0))
    {
        await rival.close();
    }

    for (const unitOfWork of boundUnitsOfWork.splice(0))
    {
        await unitOfWork.release();
    }

    resetBoundClock();
});

afterAll(async () => {
    await harness.stop();
});

describe("versions and times as the server writes them", () => {
    liveTest("a save requires the version its row was loaded with and moves it on by one, stamping the update time at the commit's one instant", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-feature-save");
        const repository = new ArticleRepository();
        const articleId = await storedArticleId("First");

        await harness.adminExecute("update voltis_live_feature_articles set version = 3 where id = $1", [articleId]);
        Clock.bind(new FrozenClock(FIRST_TIME));

        const savedVersion = await unitOfWork.inRequest(async () =>
        {
            const article = await repository.findOrFail(articleId);

            article.title = "Renamed";
            repository.stage(article);
            await unitOfWork.engine.commit();

            return article.version;
        });

        expect(savedVersion).toBe(4);
        expect(await onlyRow("select title, version, created_at, updated_at from voltis_live_feature_articles where id = $1", [articleId])).toEqual({
            title: "Renamed",
            version: 4,
            created_at: STORED_TIME,
            updated_at: FIRST_TIME,
        });
    });

    liveTest("a new row is stamped at the commit's instant, and a later request reads both times back as that instant", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-feature-stamps");
        const repository = new ArticleRepository();

        Clock.bind(new FrozenClock(FIRST_TIME));

        const articleId = await unitOfWork.inRequest(async () =>
        {
            const article = repository.make({ title: "New" });

            repository.stage(article);
            await unitOfWork.engine.commit();

            return repository.persisted(article).id;
        });
        const reread = await unitOfWork.inRequest(async () =>
        {
            const article = await repository.findOrFail(articleId);

            return [article.createdAt, article.updatedAt, article.version];
        });

        expect(reread).toEqual([FIRST_TIME, FIRST_TIME, 1]);
    });

    liveTest("updateOrCreate() of a stored row moves its version on by one in the ON CONFLICT arm, and stamps its update time", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-feature-upsert-version");
        const repository = new SubscriberRepository();

        await harness.adminExecute(
            "insert into voltis_live_feature_subscribers (email, name, version, created_at, updated_at) values ('ann@example.test', 'Ann', 3, $1, $1)",
            [STORED_TIME]
        );
        Clock.bind(new FrozenClock(FIRST_TIME));

        const upserted = await unitOfWork.inRequest(async () =>
        {
            const subscriber = await repository.updateOrCreate({ email: "ann@example.test" }, { name: "Ann Smith" });

            return [subscriber.name, subscriber.version, subscriber.updatedAt];
        });

        expect(upserted).toEqual(["Ann Smith", 4, FIRST_TIME]);
        expect(await onlyRow("select name, version, created_at, updated_at from voltis_live_feature_subscribers")).toEqual({
            name: "Ann Smith",
            version: 4,
            created_at: STORED_TIME,
            updated_at: FIRST_TIME,
        });
    });

    liveTest("a change to an aggregate's parts alone moves its root's version on, writing the root's version only", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-feature-parts-version");
        const repository = new CartRepository();
        const cartId = Number((await onlyRow("insert into voltis_live_feature_carts (owner, version) values ('ann', 2) returning id"))["id"]);

        await harness.adminExecute("insert into voltis_live_feature_cart_items (cart_id, sku) values ($1, 'first')", [cartId]);

        await unitOfWork.inRequest(async () =>
        {
            const cart = await repository.findOrFail(cartId);

            cart.add(CartItem.create("second"));
            repository.stage(cart);
            await unitOfWork.engine.commit();
        });

        expect(await onlyRow("select owner, version from voltis_live_feature_carts")).toEqual({ owner: "ann", version: 3 });
        expect((await harness.adminExecute("select sku from voltis_live_feature_cart_items order by id")).rows).toEqual([{ sku: "first" }, { sku: "second" }]);
    });
});

describe("requests that race", () => {
    liveTest("two requests saving one row: the second is stale, and its commit, with every write in it, is rolled back", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-feature-stale");
        const repository = new ArticleRepository();
        const articleId = await storedArticleId("First");

        Clock.bind(new FrozenClock(FIRST_TIME));

        const refusal = await unitOfWork.inRequest(async () =>
        {
            const article = await repository.findOrFail(articleId);

            // Another request loads the same row and saves it first.
            await unitOfWork.inRequest(async () =>
            {
                const sameArticle = await repository.findOrFail(articleId);

                sameArticle.title = "Saved by the other request";
                repository.stage(sameArticle);
                await unitOfWork.engine.commit();
            });

            article.title = "Saved by the stale request";
            repository.stage(article);
            repository.stage(repository.make({ title: "Written beside the stale save" }));

            return await FailureCapture.rejection(async () => await unitOfWork.engine.commit(), StaleEntityError);
        });

        expect([refusal.reason, refusal.versionChecked]).toEqual(["update-affected-no-row", true]);
        expect((await harness.adminExecute("select title, version from voltis_live_feature_articles order by id")).rows).toEqual([
            { title: "Saved by the other request", version: 2 },
        ]);
    });

    liveTest("an unchecked retirement over a save another request made: the retirement stands, after the save", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-feature-retire-race");
        const repository = new ArticleRepository();
        const articleId = await storedArticleId("First");

        Clock.bind(new FrozenClock(FIRST_TIME));

        await unitOfWork.inRequest(async () =>
        {
            const article = await repository.findOrFail(articleId);

            await unitOfWork.inRequest(async () =>
            {
                const sameArticle = await repository.findOrFail(articleId);

                sameArticle.title = "Saved by the other request";
                repository.stage(sameArticle);
                await unitOfWork.engine.commit();
            });

            repository.remove(article);
            await unitOfWork.engine.commit();
        });

        expect(await onlyRow("select title, version, deleted_at from voltis_live_feature_articles")).toEqual({
            title: "Saved by the other request",
            version: 3,
            deleted_at: FIRST_TIME,
        });
    });

    liveTest("a retirement over one another request made since the load is no failure, and the row keeps the time it was first retired at", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-feature-retire-twice");
        const repository = new ArticleRepository();
        const articleId = await storedArticleId("First");

        await unitOfWork.inRequest(async () =>
        {
            const article = await repository.findOrFail(articleId);

            Clock.bind(new FrozenClock(FIRST_TIME));
            await unitOfWork.inRequest(async () =>
            {
                repository.remove(await repository.findOrFail(articleId));
                await unitOfWork.engine.commit();
            });

            Clock.bind(new FrozenClock(SECOND_TIME));
            repository.remove(article);
            await unitOfWork.engine.commit();

            expect(article.deletedAt).toBeNull();
            expect(await repository.find(articleId)).toBeNull();
        });

        expect(await onlyRow("select version, deleted_at, updated_at from voltis_live_feature_articles")).toEqual({
            version: 2,
            deleted_at: FIRST_TIME,
            updated_at: FIRST_TIME,
        });
    });

    liveTest("a retirement of a row deleted since the load is no failure either, as a DELETE of a row already gone is none", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-feature-retire-gone");
        const repository = new ArticleRepository();
        const articleId = await storedArticleId("First");

        Clock.bind(new FrozenClock(FIRST_TIME));

        await unitOfWork.inRequest(async () =>
        {
            const article = await repository.findOrFail(articleId);

            await harness.adminExecute("delete from voltis_live_feature_articles where id = $1", [articleId]);

            repository.remove(article);
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select id from voltis_live_feature_articles")).rows).toEqual([]);
    });

    liveTest("two firstOrCreate() calls meeting another session's INSERT of their key both hand back that session's row, and one row is stored", async () => {
        const applicationName = "voltis-live-feature-upsert-race";
        const unitOfWork = bindUnitOfWork(applicationName);
        const repository = new SubscriberRepository();
        const rival = await harness.openConnection({ applicationName: "voltis-live-feature-upsert-race-rival" });

        rivalSessions.push(rival);
        await rival.execute({ text: "begin", parameters: [] });
        await rival.execute({ text: "insert into voltis_live_feature_subscribers (email, name) values ('raced@example.test', 'Rival')", parameters: [] });

        const upserts = Promise.all([
            unitOfWork.inRequest(async () =>
            {
                const subscriber = await repository.firstOrCreate({ email: "raced@example.test" }, { name: "First request" });

                return { id: subscriber.id, name: subscriber.name };
            }),
            unitOfWork.inRequest(async () =>
            {
                const subscriber = await repository.firstOrCreate({ email: "raced@example.test" }, { name: "Second request" });

                return { id: subscriber.id, name: subscriber.name };
            }),
        ]);

        // Both INSERTs wait on the rival's row before it commits.
        await waitForValue(
            async () => await backendStates(harness, applicationName),
            (backends) => backends.filter((backend) => backend.waitEventType === "Lock").length === 2,
            "both requests' INSERTs wait on the rival's row"
        );
        await rival.execute({ text: "commit", parameters: [] });

        const [first, second] = await upserts;
        const stored = await onlyRow("select id, name, count(*) over () as stored from voltis_live_feature_subscribers");

        expect([first.name, second.name, first.id === second.id]).toEqual(["Rival", "Rival", true]);
        expect([Number(stored["id"]), stored["stored"]]).toEqual([first.id, "1"]);
    }, 15_000);
});

describe("keys, versions and transactions", () => {
    liveTest("an upsert inside transactional() is rolled back with it, and the request holds nothing for the row afterwards", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-feature-upsert-rollback");
        const repository = new SubscriberRepository();
        const workFailure = new Error("the work fails after its upsert");

        const foundAfterwards = await unitOfWork.inRequest(async () =>
        {
            const caught = await FailureCapture.rejection(async () => await unitOfWork.engine.transactional(async () =>
            {
                await repository.firstOrCreate({ email: "rolled@example.test" }, { name: "Rolled back" });

                throw workFailure;
            }));

            expect(caught).toBe(workFailure);

            return await repository.query().where(subscribers.email.eq("rolled@example.test")).first();
        });

        expect(foundAfterwards).toBeNull();
        expect(await onlyRow("select count(*) as stored from voltis_live_feature_subscribers")).toEqual({ stored: "0" });
    });

    liveTest("a serial() key and its version: the INSERT takes both from the server, and a save moves the version on", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-feature-serial");
        const repository = new TallyRepository();

        const [insertedId, insertedVersion, savedVersion] = await unitOfWork.inRequest(async () =>
        {
            const tally = repository.make({ label: "first" });

            repository.stage(tally);
            await unitOfWork.engine.commit();

            const persisted = repository.persisted(tally);
            const versionAfterInsert = persisted.version;

            persisted.label = "renamed";
            repository.stage(persisted);
            await unitOfWork.engine.commit();

            return [persisted.id, versionAfterInsert, persisted.version];
        });

        expect([insertedId, insertedVersion, savedVersion]).toEqual([1, 1, 2]);
        expect(await onlyRow("select id, label, version from voltis_live_feature_tallies")).toEqual({ id: 1, label: "renamed", version: 2 });
    });

    liveTest("an int8 version past the numbers' safe range is required and moved on by its exact digits", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-feature-int8-version");
        const repository = new LedgerRepository();
        const ledgerId = Number((await onlyRow(
            "insert into voltis_live_feature_ledgers (name, revision) values ('main', 9007199254740993) returning id"
        ))["id"]);

        const revisions = await unitOfWork.inRequest(async () =>
        {
            const ledger = await repository.findOrFail(ledgerId);
            const loadedRevision = ledger.revision;

            ledger.name = "main, renamed";
            repository.stage(ledger);
            await unitOfWork.engine.commit();

            return [loadedRevision, ledger.revision];
        });

        expect(revisions).toEqual(["9007199254740993", "9007199254740994"]);
        expect(await onlyRow("select revision::text as revision from voltis_live_feature_ledgers")).toEqual({ revision: "9007199254740994" });
    });

    liveTest("a version handed out by versionOf() is accepted by expectVersion() while it stands, and refused before any SQL once a save has moved it", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-feature-expected-version");
        const repository = new ArticleRepository();
        const articleId = await storedArticleId("First");

        const handedOut = await unitOfWork.inRequest(async () => repository.versionOf(await repository.findOrFail(articleId)));

        await unitOfWork.inRequest(async () =>
        {
            const article = await repository.findOrFail(articleId);

            repository.expectVersion(article, handedOut);
            article.title = "Saved with the version handed out";
            repository.stage(article);
            await unitOfWork.engine.commit();
        });

        const refusal = await unitOfWork.inRequest(async () =>
        {
            const article = await repository.findOrFail(articleId);

            return FailureCapture.thrown(() => repository.expectVersion(article, handedOut), StaleEntityError);
        });

        expect([handedOut, refusal.reason]).toEqual(["1", "expected-version-mismatch"]);
        expect(await onlyRow("select title, version from voltis_live_feature_articles")).toEqual({ title: "Saved with the version handed out", version: 2 });
    });
});

describe("updateOrCreate()'s guard", () => {
    liveTest("an upsert of the values a row already holds moves neither its update time nor its version, a json value compared as its text", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-feature-guard-unchanged");
        const repository = new TopicRepository();
        const values = { title: "First", settings: { theme: "dark" } };

        Clock.bind(new FrozenClock(FIRST_TIME));
        await unitOfWork.inRequest(async () => await repository.updateOrCreate({ slug: "first" }, values));
        Clock.bind(new FrozenClock(SECOND_TIME));
        await unitOfWork.inRequest(async () => await repository.updateOrCreate({ slug: "first" }, values));

        expect(await onlyRow("select title, settings, version, updated_at from voltis_live_feature_topics")).toEqual({
            title: "First",
            settings: { theme: "dark" },
            version: 1,
            updated_at: FIRST_TIME,
        });
    });

    liveTest("a citext value changed only in case and a numeric changed only in scale are written, since the guard compares their text", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-feature-guard-text");
        const repository = new TopicRepository();

        await unitOfWork.inRequest(async () => await repository.updateOrCreate({ slug: "first" }, { handle: "Ada", price: "1.0" }));
        await unitOfWork.inRequest(async () => await repository.updateOrCreate({ slug: "first" }, { handle: "ADA", price: "1.0" }));
        await unitOfWork.inRequest(async () => await repository.updateOrCreate({ slug: "first" }, { handle: "ADA", price: "1.00" }));

        expect(await onlyRow("select handle::text as handle, price::text as price, version from voltis_live_feature_topics")).toEqual({
            handle: "ADA",
            price: "1.00",
            version: 3,
        });
    });

    liveTest("an encrypted value always updates, since its ciphertext is new each time", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-feature-guard-encrypted", { withEncryption: true });
        const repository = new TopicRepository();

        await unitOfWork.inRequest(async () => await repository.updateOrCreate({ slug: "first" }, { secret: "the same secret" }));
        await unitOfWork.inRequest(async () => await repository.updateOrCreate({ slug: "first" }, { secret: "the same secret" }));

        expect(await onlyRow("select version from voltis_live_feature_topics")).toEqual({ version: 2 });
    });

    liveTest("with no values it is firstOrCreate(): a missing row is inserted, stamped, and an existing one is read back untouched", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-feature-guard-no-values");
        const repository = new TopicRepository();

        Clock.bind(new FrozenClock(FIRST_TIME));
        await unitOfWork.inRequest(async () => await repository.updateOrCreate({ slug: "first" }, {}));
        Clock.bind(new FrozenClock(SECOND_TIME));

        const readBack = await unitOfWork.inRequest(async () =>
        {
            const topic = await repository.updateOrCreate({ slug: "first" }, {});

            return [topic.version, topic.createdAt, topic.updatedAt];
        });

        expect(readBack).toEqual([1, FIRST_TIME, FIRST_TIME]);
        expect(await onlyRow("select version, updated_at from voltis_live_feature_topics")).toEqual({ version: 1, updated_at: FIRST_TIME });
    });
});
