import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { StaleEntityError } from "@voltis/modules/Database/Errors/StaleEntityError";
import { db } from "@voltis/modules/Database/Helpers/db";
import { ownsMany } from "@voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "@voltis/modules/Database/Orm/Helpers/parts";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { excluded } from "@voltis/modules/Database/Query/Helpers/excluded";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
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
import { withLiveManager } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { LiveUnitOfWork } from "@voltis/modules/Testing/Internal/Database/LiveUnitOfWork";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * The columns a table's `timestamps` and `versionColumn` options manage,
 * as PostgreSQL stores them from the query builder's writes: an INSERT
 * stamped at the statement's one time beside the columns the server
 * fills itself, an UPDATE stamped and its version moved on, an
 * increment moving the version alone, an insert-select's rows left to
 * the columns' defaults while its ON CONFLICT arm is stamped, a write in
 * a select's WITH clause stamped though a template carries it, and a
 * builder write moving a version under a request that loaded the row,
 * so the request's save of it, or of an aggregate's part, is stale.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

// The managers `withLiveManager` builds log their shutdown.
ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "managed_columns" });

const posts = table("voltis_live_managed_posts", {
    id: idPrimaryKey(),
    slug: text().unique(),
    title: text(),
    status: text().default("draft"),
    views: integer().default(0),
    version: integer().default(1),
    ...timestamps(),
}, { timestamps: true, versionColumn: true });
const drafts = table("voltis_live_managed_drafts", { id: idPrimaryKey(), slug: text(), title: text() });
const orders = table("voltis_live_managed_orders", { id: idPrimaryKey(), reference: text() });
const orderLines = table("voltis_live_managed_order_lines", {
    id: idPrimaryKey(),
    orderId: foreignId((): ReferencedColumn => orders.id),
    sku: text(),
    quantity: integer(),
    version: integer().default(1),
    ...timestamps(),
}, { timestamps: true, versionColumn: true });

class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;
}

class OrderLine extends Entity<number>
{
    private readonly sku: string;
    private quantity: number;

    private constructor(identity: Identity<number>, sku: string, quantity: number)
    {
        super(identity);
        this.sku = sku;
        this.quantity = quantity;
    }

    public static reconstitute(id: number, sku: string, quantity: number): OrderLine
    {
        return new OrderLine(Identity.of(id), sku, quantity);
    }

    public getSku(): string
    {
        return this.sku;
    }

    public getQuantity(): number
    {
        return this.quantity;
    }

    public setQuantity(quantity: number): void
    {
        this.quantity = quantity;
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
            toDomain: (row) => OrderLine.reconstitute(row.id, row.sku, row.quantity),
            toRow: (line) => ({ sku: line.getSku(), quantity: line.getQuantity() }),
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

/** The unique constraint `posts` declares over its slug, which the DDL creates under the same name. */
function declaredSlugConstraintName(): string
{
    const [slugConstraint] = posts.$definition.uniqueConstraints;

    if (slugConstraint === undefined)
    {
        throw new Error("expected 'voltis_live_managed_posts' to declare a unique constraint over its slug, but it declares none");
    }

    return slugConstraint.name;
}

/** The times the frozen clock stands at, long before any time the server's own now() reads. */
const STORED_TIME = Instant.fromIso("2020-01-01T00:00:00Z");
const FIRST_TIME = Instant.fromIso("2020-01-02T09:00:01Z");
const SECOND_TIME = Instant.fromIso("2020-01-02T09:00:02Z");

const TABLE_NAMES = [
    "voltis_live_managed_posts",
    "voltis_live_managed_drafts",
    "voltis_live_managed_orders",
    "voltis_live_managed_order_lines",
] as const;

const boundUnitsOfWork: LiveUnitOfWork[] = [];

async function withConnection<ResultType>(applicationName: string, work: (connection: DatabaseConnection) => Promise<ResultType>): Promise<ResultType>
{
    return await withLiveManager(harness, { applicationName: applicationName, withEncryption: false }, work);
}

/** A post stored through the admin connection, stamped at `STORED_TIME`; its id. */
async function storedPostId(slug: string, title: string): Promise<number>
{
    const result = await harness.adminExecute(
        "insert into voltis_live_managed_posts (slug, title, created_at, updated_at) values ($1, $2, $3, $3) returning id",
        [slug, title, STORED_TIME]
    );

    return Number(result.rows[0]?.["id"]);
}

/** A post's managed columns as the server holds them. */
async function managedColumnsOf(slug: string): Promise<{ readonly title: string; readonly status: string; readonly version: number; readonly createdAt: Instant; readonly updatedAt: Instant }>
{
    const result = await harness.adminExecute(
        "select title, status, version, created_at, updated_at from voltis_live_managed_posts where slug = $1",
        [slug]
    );
    const row = result.rows[0];

    if (row === undefined)
    {
        throw new Error(`expected a stored post with the slug '${slug}', but none is stored`);
    }

    return {
        title: String(row["title"]),
        status: String(row["status"]),
        version: Number(row["version"]),
        createdAt: row["created_at"] as Instant,
        updatedAt: row["updated_at"] as Instant,
    };
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw(`
        create table voltis_live_managed_posts (
            id bigint generated always as identity primary key,
            slug text not null,
            title text not null,
            status text not null default 'draft',
            views integer not null default 0,
            version integer not null default 1,
            created_at timestamptz(3) not null default now(),
            updated_at timestamptz(3) not null default now(),
            constraint ${declaredSlugConstraintName()} unique (slug)
        );
        create table voltis_live_managed_drafts (id bigint generated always as identity primary key, slug text not null, title text not null);
        create table voltis_live_managed_orders (id bigint generated always as identity primary key, reference text not null);
        create table voltis_live_managed_order_lines (
            id bigint generated always as identity primary key,
            order_id bigint not null references voltis_live_managed_orders (id),
            sku text not null,
            quantity integer not null,
            version integer not null default 1,
            created_at timestamptz(3) not null default now(),
            updated_at timestamptz(3) not null default now()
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
    for (const unitOfWork of boundUnitsOfWork.splice(0))
    {
        await unitOfWork.release();
    }

    resetBoundClock();
});

afterAll(async () => {
    await harness.stop();
});

describe("the query builder's writes", () => {
    liveTest("an INSERT stamps both times at the statement's one time, beside the columns the server fills from their defaults", async () => {
        Clock.bind(new FrozenClock(FIRST_TIME));

        await withConnection("voltis-live-managed-insert", async (connection) =>
            await connection.insert(posts).values({ slug: "first", title: "First" }).execute());

        expect(await managedColumnsOf("first")).toEqual({
            title: "First",
            status: "draft",
            version: 1,
            createdAt: FIRST_TIME,
            updatedAt: FIRST_TIME,
        });
    });

    liveTest("an UPDATE that sets a value stamps the update time and moves the version on, and an increment alone moves the version only", async () => {
        await storedPostId("first", "First");

        await withConnection("voltis-live-managed-update", async (connection) =>
        {
            Clock.bind(new FrozenClock(FIRST_TIME));
            await connection.update(posts).set({ title: "Renamed" }).where(posts.slug.eq("first")).execute();

            Clock.bind(new FrozenClock(SECOND_TIME));
            await connection.update(posts).increment(posts.views).where(posts.slug.eq("first")).execute();
        });

        expect(await managedColumnsOf("first")).toEqual({
            title: "Renamed",
            status: "draft",
            version: 3,
            createdAt: STORED_TIME,
            updatedAt: FIRST_TIME,
        });
    });

    liveTest("an insert-select leaves its rows to the columns' defaults, while its ON CONFLICT arm stamps the update time and moves the version on", async () => {
        await storedPostId("first", "First");
        await harness.adminExecuteRaw("insert into voltis_live_managed_drafts (slug, title) values ('first', 'First, redrafted'), ('second', 'Second')");
        Clock.bind(new FrozenClock(FIRST_TIME));

        await withConnection("voltis-live-managed-insert-select", async (connection) =>
            await connection.insert(posts).columns(posts.slug, posts.title)
                .from(connection.from(drafts).select(drafts.slug, drafts.title))
                .onConflict(posts.slug).doUpdate({ set: { title: excluded(posts.title) } })
                .execute());

        const updated = await managedColumnsOf("first");
        const inserted = await managedColumnsOf("second");

        expect([updated.title, updated.version, updated.createdAt, updated.updatedAt]).toEqual(["First, redrafted", 2, STORED_TIME, FIRST_TIME]);
        // The server's own now(), a real time, long after the frozen clock's.
        expect([inserted.version, inserted.createdAt.isAfter(FIRST_TIME), inserted.updatedAt.isAfter(FIRST_TIME)]).toEqual([1, true, true]);
    });

    liveTest("a write in a select's WITH clause is stamped as the builder stamps it, though a tagged template carries the select", async () => {
        await storedPostId("first", "First");
        Clock.bind(new FrozenClock(FIRST_TIME));

        await withConnection("voltis-live-managed-template", async (connection) =>
        {
            const moved = connection.update(posts).set({ status: "moved" }).where(posts.slug.eq("first")).returning(posts.id).as("moved");

            await connection.sql`${connection.with(moved).from(drafts).select(drafts.id)}`;
        });

        const moved = await managedColumnsOf("first");

        expect([moved.status, moved.version, moved.updatedAt]).toEqual(["moved", 2, FIRST_TIME]);
    });
});

describe("a builder write under a request that loaded the row", () => {
    liveTest("moves the version, so the request's save of the row is stale; withoutVersioning() leaves it alone, and the save goes through", async () => {
        const unitOfWork = LiveUnitOfWork.bind(harness, { applicationName: "voltis-live-managed-stale-save", withEncryption: false });
        const repository = new PostRepository();
        const postId = await storedPostId("first", "First");

        boundUnitsOfWork.push(unitOfWork);
        Clock.bind(new FrozenClock(FIRST_TIME));

        const refusal = await unitOfWork.inRequest(async () =>
        {
            const post = await repository.findOrFail(postId);

            await db().update(posts).set({ status: "pinned" }).where(posts.id.eq(postId)).execute();
            post.title = "Saved after the builder's write";
            repository.stage(post);

            return await FailureCapture.rejection(async () => await unitOfWork.engine.commit(), StaleEntityError);
        });

        expect([refusal.reason, refusal.versionChecked]).toEqual(["update-affected-no-row", true]);

        await unitOfWork.inRequest(async () =>
        {
            const post = await repository.findOrFail(postId);

            await db().update(posts).set({ status: "featured" }).withoutVersioning().where(posts.id.eq(postId)).execute();
            post.title = "Saved after the builder's unversioned write";
            repository.stage(post);
            await unitOfWork.engine.commit();
        });

        const saved = await managedColumnsOf("first");

        // The pinned write moved the version to 2, the unversioned one
        // left it, and the save moved it to 3.
        expect([saved.title, saved.status, saved.version]).toEqual(["Saved after the builder's unversioned write", "featured", 3]);
    });

    liveTest("a builder write to an aggregate's part moves the part's version, so the aggregate's save of that part is stale", async () => {
        const unitOfWork = LiveUnitOfWork.bind(harness, { applicationName: "voltis-live-managed-stale-part", withEncryption: false });
        const repository = new OrderRepository();
        const orderId = Number((await harness.adminExecute("insert into voltis_live_managed_orders (reference) values ('ORD-1') returning id")).rows[0]?.["id"]);
        const lineId = Number((await harness.adminExecute(
            "insert into voltis_live_managed_order_lines (order_id, sku, quantity) values ($1, 'sku-1', 1) returning id",
            [orderId]
        )).rows[0]?.["id"]);

        boundUnitsOfWork.push(unitOfWork);
        Clock.bind(new FrozenClock(FIRST_TIME));

        const refusal = await unitOfWork.inRequest(async () =>
        {
            const order = await repository.findOrFail(orderId);

            await db().update(orderLines).set({ sku: "sku-1, changed elsewhere" }).where(orderLines.id.eq(lineId)).execute();
            order.getLines()[0]?.setQuantity(5);
            repository.stage(order);

            return await FailureCapture.rejection(async () => await unitOfWork.engine.commit(), StaleEntityError);
        });

        expect([refusal.reason, refusal.versionChecked]).toEqual(["update-affected-no-row", true]);
        expect((await harness.adminExecute("select sku, quantity, version from voltis_live_managed_order_lines")).rows).toEqual([
            { sku: "sku-1, changed elsewhere", quantity: 1, version: 2 },
        ]);
    });
});
