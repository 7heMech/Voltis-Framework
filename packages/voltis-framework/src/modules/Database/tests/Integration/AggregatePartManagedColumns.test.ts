import { afterEach, describe, expect, test } from "bun:test";

import { StaleEntityError } from "#voltis/modules/Database/Errors/StaleEntityError";
import { ownsMany } from "#voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "#voltis/modules/Database/Orm/Helpers/parts";
import { AggregateRepository } from "#voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { timestamps } from "#voltis/modules/Database/Schema/Helpers/timestamps";
import { Clock } from "#voltis/modules/DateTime/Clock";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { resetBoundClock } from "#voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { AggregateRoot } from "#voltis/modules/Domain/AggregateRoot";
import { Entity } from "#voltis/modules/Domain/Entity";
import { Identity } from "#voltis/modules/Domain/Identity";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { InferInsert } from "#voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "#voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * A part table's own `timestamps` and `versionColumn` options, which a
 * commit honours for its rows as it does for a root's: a new part is
 * stamped with both times and starts at its column's default version,
 * a changed part's UPDATE stamps its update time and requires the
 * version its row was loaded with, moving it on, and one that affects
 * no row fails with `StaleEntityError`. The root here declares neither
 * option, so a change to the parts alone writes the part rows and
 * nothing of the root. Without this, a part's update time would never
 * move and two requests editing one line would overwrite each other.
 */

const orders = table("orders", { id: idPrimaryKey(), reference: text() });
const orderLines = table("order_lines", {
    id: idPrimaryKey(),
    orderId: foreignId((): ReferencedColumn => orders.id),
    sku: text(),
    quantity: integer(),
    version: integer().default(1),
    ...timestamps(),
}, { timestamps: true, versionColumn: true });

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

    public static create(sku: string, quantity: number): OrderLine
    {
        return new OrderLine(Identity.pending(), sku, quantity);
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

    public changeQuantity(quantity: number): void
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

    public add(line: OrderLine): void
    {
        this.lines.push(line);
    }
}

type OrderParts = { readonly lines: OrderLine[] };

class OrderRepository extends AggregateRepository<typeof orders, Order, OrderParts>
{
    protected readonly table = orders;

    // The part models neither its times nor its version: the commit keeps them.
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

const COMMIT_TIME = Instant.fromIso("2026-10-19T12:00:00Z");
const STORED_TIME = Instant.fromIso("2026-01-01T00:00:00Z");

const boundDatabases: FakeOrmDatabase[] = [];

function bindStoredRows(): FakeOrmDatabase
{
    Clock.bind(new FrozenClock(COMMIT_TIME));

    const database = FakeOrmDatabase.bind()
        .hold("orders", [{ id: 7, reference: "R-7" }])
        .hold("order_lines", [{ id: 71, order_id: 7, sku: "A", quantity: 1, version: 4, created_at: STORED_TIME, updated_at: STORED_TIME }]);

    boundDatabases.push(database);

    return database;
}

/** The write statements, with their parameters, in the order they were sent. */
function writesOf(database: FakeOrmDatabase): readonly { readonly text: string; readonly parameters: readonly unknown[] }[]
{
    return database.statements()
        .filter((statement) => /^(insert|update|delete)\b/.test(statement.text))
        .map((statement) => ({ text: statement.text, parameters: statement.parameters }));
}

async function failureOf(work: () => Promise<unknown>): Promise<unknown>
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

describe("a part table with its own timestamps and version", () => {
    test("a new part is stamped with both times and starts at its column's default version", async () => {
        const database = bindStoredRows();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(7);

            order.add(OrderLine.create("B", 2));
            repository.stage(order);
            await database.engine.commit();
        });

        const writes = writesOf(database);

        // The column list leaves the version out, to its default; RETURNING reads it back.
        expect(writes).toHaveLength(1);
        expect(writes[0]?.text).toStartWith('insert into "order_lines" ("sku", "quantity", "created_at", "updated_at", "order_id") values ($1, $2, $3, $4, $5) returning ');
        expect(writes[0]?.parameters).toEqual(["B", 2, COMMIT_TIME, COMMIT_TIME, 7]);
    });

    test("a changed part's UPDATE stamps its update time and requires the version its row was loaded with, and the root is not written", async () => {
        const database = bindStoredRows();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(7);

            order.getLines()[0]?.changeQuantity(3);
            repository.stage(order);
            await database.engine.commit();
        });

        expect(writesOf(database)).toEqual([{
            text: 'update "order_lines" set "quantity" = $1, "updated_at" = $2, "version" = "order_lines"."version" + $3 ' +
                'where "order_lines"."id" = $4 and "order_lines"."version" = $5',
            parameters: [3, COMMIT_TIME, 1, 71, 4],
        }]);
    });

    test("the next UPDATE of the part requires the version the first moved it to", async () => {
        const database = bindStoredRows();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(7);
            const line = order.getLines()[0];

            line?.changeQuantity(3);
            repository.stage(order);
            await database.engine.commit();

            line?.changeQuantity(4);
            repository.stage(order);
            await database.engine.commit();
        });

        expect(writesOf(database).map((write) => write.parameters.at(-1))).toEqual([4, 5]);
    });

    test("a part's UPDATE that affects no row — saved by someone else since — fails with StaleEntityError", async () => {
        const database = bindStoredRows();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(7);

            order.getLines()[0]?.changeQuantity(3);
            repository.stage(order);
            database.answerNoRowsToNextStatementContaining('update "order_lines"');

            const failure = await failureOf(async () => await database.engine.commit());

            expect(failure).toBeInstanceOf(StaleEntityError);
            expect((failure as StaleEntityError).versionChecked).toBe(true);
            expect((failure as StaleEntityError).reason).toBe("update-affected-no-row");
        });
    });

    test("an unchanged part writes nothing, so its update time and version stay", async () => {
        const database = bindStoredRows();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(await repository.findOrFail(7));
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
    });
});
