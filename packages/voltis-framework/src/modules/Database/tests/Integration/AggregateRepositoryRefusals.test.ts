import { afterEach, describe, expect, test } from "bun:test";

import { GlobalServiceNotBoundError } from "#voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import { RepositoryDefinitionError } from "#voltis/modules/Database/Errors/RepositoryDefinitionError";
import { duplicateOf } from "#voltis/modules/Database/Orm/Helpers/duplicateOf";
import { ownsMany } from "#voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "#voltis/modules/Database/Orm/Helpers/parts";
import { AggregateRepository } from "#voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { bigint } from "#voltis/modules/Database/Schema/Helpers/bigint";
import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { numeric } from "#voltis/modules/Database/Schema/Helpers/numeric";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { uuid } from "#voltis/modules/Database/Schema/Helpers/uuid";
import { ConstraintDeferrability } from "#voltis/modules/Database/Types/ConstraintDeferrability";
import { AggregateRoot } from "#voltis/modules/Domain/AggregateRoot";
import { Entity } from "#voltis/modules/Domain/Entity";
import { Identity } from "#voltis/modules/Domain/Identity";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { PartSet } from "#voltis/modules/Database/Orm/Parts/PartSet";
import type { InferInsert } from "#voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "#voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";

/**
 * What an aggregate repository refuses with `RepositoryDefinitionError`,
 * naming the fix, before any SQL: part declarations the commit could not
 * rely on and duplicate translations that could never fire, when the
 * repository is first used; new entities the database could not hand
 * a key to, at the commit; and a `toRow()` returning a property its
 * table does not declare, whenever the unit of work reads the mapping.
 * Without each refusal the declaration
 * would fail later and less clearly — at the database, at the next
 * commit — or, for a translation, never fire at all.
 */

const orders = table("orders", { id: idPrimaryKey(), reference: text().unique(), note: text() });
const orderLines = table("order_lines", {
    id: idPrimaryKey(),
    orderId: foreignId((): ReferencedColumn => orders.id),
    sku: text(),
    quantity: integer(),
});
const nullableViaLines = table("order_lines", {
    id: idPrimaryKey(),
    orderId: foreignId((): ReferencedColumn => orders.id).nullable(),
    sku: text(),
    quantity: integer(),
});
const numericViaLines = table("order_lines", {
    id: idPrimaryKey(),
    orderId: numeric().references((): ReferencedColumn => orders.id),
    sku: text(),
    quantity: integer(),
});
const unreferencedViaLines = table("order_lines", { id: idPrimaryKey(), orderId: bigint().asNumber(), sku: text(), quantity: integer() });
const deferredViaLines = table("order_lines", {
    id: idPrimaryKey(),
    orderId: foreignId((): ReferencedColumn => orders.id, { deferrable: ConstraintDeferrability.InitiallyDeferred }),
    sku: text(),
    quantity: integer(),
});
const keyedByViaLines = table(
    "order_lines",
    { orderId: foreignId((): ReferencedColumn => orders.id), sku: text(), quantity: integer() },
    { primaryKey: ["orderId", "sku"] }
);
const otherConnectionLines = table("order_lines", {
    id: idPrimaryKey(),
    orderId: foreignId((): ReferencedColumn => orders.id),
    sku: text(),
    quantity: integer(),
}, { connection: "other" });
const pairs = table("pairs", { a: text(), b: text(), label: text() }, { primaryKey: ["a", "b"] });
const pairNotes = table("pair_notes", { id: idPrimaryKey(), pairA: text().references((): ReferencedColumn => pairs.a), body: text() });
const bigRoots = table("big_roots", { id: bigint().asBigInt().identity().primaryKey(), label: text() });
const products = table("products", { id: uuid().primaryKey(), sku: text() });

class OrderLine extends Entity<number>
{
    private readonly sku: string;

    private constructor(identity: Identity<number>, sku: string)
    {
        super(identity);
        this.sku = sku;
    }

    public static create(sku: string): OrderLine
    {
        return new OrderLine(Identity.pending(), sku);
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

    public static create(reference: string): Order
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
}

/** A line that is a plain object: it has no identity the framework can hand a key to. */
class PlainLine
{
    public readonly sku: string;

    public constructor(sku: string)
    {
        this.sku = sku;
    }
}

class PlainLineOrder extends AggregateRoot<number>
{
    public readonly lines: PlainLine[];

    private constructor(identity: Identity<number>, lines: PlainLine[])
    {
        super(identity);
        this.lines = lines;
    }

    public static create(lines: PlainLine[]): PlainLineOrder
    {
        return new PlainLineOrder(Identity.pending(), lines);
    }

    public static reconstitute(id: number, lines: PlainLine[]): PlainLineOrder
    {
        return new PlainLineOrder(Identity.of(id), lines);
    }
}

class Pair extends AggregateRoot<string>
{
    public readonly a: string;
    public readonly b: string;

    private constructor(identity: Identity<string>, a: string, b: string)
    {
        super(identity);
        this.a = a;
        this.b = b;
    }

    public static create(a: string, b: string): Pair
    {
        return new Pair(Identity.pending(), a, b);
    }

    public static reconstitute(a: string, b: string): Pair
    {
        return new Pair(Identity.of(`${a}/${b}`), a, b);
    }
}

class BigRoot extends AggregateRoot<number>
{
    public readonly label: string;

    private constructor(identity: Identity<number>, label: string)
    {
        super(identity);
        this.label = label;
    }

    public static create(label: string): BigRoot
    {
        return new BigRoot(Identity.pending(), label);
    }
}

class Product extends AggregateRoot<string>
{
    public readonly sku: string;

    private constructor(identity: Identity<string>, sku: string)
    {
        super(identity);
        this.sku = sku;
    }

    public static createWithoutId(sku: string): Product
    {
        return new Product(Identity.pending(), sku);
    }

    public static reconstitute(id: string, sku: string): Product
    {
        return new Product(Identity.of(id), sku);
    }
}

type LinesOnly = { readonly lines: OrderLine[] };

/** An order repository with one `lines` part over `lineTable`, by `via` — the declarations below vary those. */
function linesOver(lineTable: typeof orderLines, via: typeof orderLines.orderId): PartSet<typeof orders, Order, LinesOnly>
{
    return parts(orders, {
        lines: ownsMany(lineTable, {
            via: via,
            children: (order: Order) => order.getLines(),
            toDomain: (row) => OrderLine.reconstitute(row.id, row.sku),
            toRow: (line) => ({ sku: line.getSku(), quantity: 1 }),
        }),
    });
}

abstract class LinesOrderRepository extends AggregateRepository<typeof orders, Order, LinesOnly>
{
    protected readonly table = orders;

    protected toDomain(row: InferRow<typeof orders>, orderParts: LinesOnly): Order
    {
        return Order.reconstitute(row.id, row.reference, orderParts.lines);
    }

    protected toRow(order: Order): InferInsert<typeof orders>
    {
        return { reference: order.getReference(), note: "" };
    }
}

/** The order aggregate as declared to work: its lines owned through their NOT NULL order key. */
class OrderRepository extends LinesOrderRepository
{
    protected override readonly parts = linesOver(orderLines, orderLines.orderId);
}

// The variant tables declare the same columns differently, so they pass
// where `orderLines` is expected; each is cast to that declaration.
class NullableViaRepository extends LinesOrderRepository
{
    protected override readonly parts = linesOver(nullableViaLines as never, nullableViaLines.orderId as never);
}

class NumericViaRepository extends LinesOrderRepository
{
    protected override readonly parts = linesOver(numericViaLines as never, numericViaLines.orderId as never);
}

class UnreferencedViaRepository extends LinesOrderRepository
{
    protected override readonly parts = linesOver(unreferencedViaLines as never, unreferencedViaLines.orderId as never);
}

class DeferredViaRepository extends LinesOrderRepository
{
    protected override readonly parts = linesOver(deferredViaLines as never, deferredViaLines.orderId as never);
}

class KeyedByViaRepository extends LinesOrderRepository
{
    protected override readonly parts = linesOver(keyedByViaLines as never, keyedByViaLines.orderId as never);
}

class OtherConnectionRepository extends LinesOrderRepository
{
    protected override readonly parts = linesOver(otherConnectionLines as never, otherConnectionLines.orderId as never);
}

class ViaOfAnotherTableRepository extends LinesOrderRepository
{
    protected override readonly parts = linesOver(orderLines, pairNotes.id as never);
}

class PartsOverAnotherTableRepository extends LinesOrderRepository
{
    protected override readonly parts = parts(orderLines, {}) as never;
}

class CompositeOwnerRepository extends AggregateRepository<typeof pairs, Pair, { readonly notes: OrderLine[] }>
{
    protected readonly table = pairs;
    protected override readonly parts = parts(pairs, {
        notes: ownsMany(pairNotes, {
            via: pairNotes.pairA,
            children: (_pair: Pair): readonly OrderLine[] => [],
            toDomain: (row) => OrderLine.reconstitute(row.id, row.body),
            toRow: (line) => ({ body: line.getSku() }),
        }),
    });

    protected toDomain(row: InferRow<typeof pairs>): Pair
    {
        return Pair.reconstitute(row.a, row.b);
    }

    protected toRow(pair: Pair): InferInsert<typeof pairs>
    {
        return { a: pair.a, b: pair.b, label: "" };
    }
}

class UndeclaredKeyTranslationRepository extends LinesOrderRepository
{
    protected override readonly parts = linesOver(orderLines, orderLines.orderId);
    protected override readonly duplicates = [duplicateOf(orders.note, (_order: Order) => new Error("taken"))];
}

class AnotherTablesColumnTranslationRepository extends LinesOrderRepository
{
    protected override readonly parts = linesOver(orderLines, orderLines.orderId);
    protected override readonly duplicates = [duplicateOf(orderLines.sku, (_order: Order) => new Error("taken"))];
}

class TwiceTranslatedKeyRepository extends LinesOrderRepository
{
    protected override readonly parts = linesOver(orderLines, orderLines.orderId);
    protected override readonly duplicates = [
        duplicateOf(orders.reference, (_order: Order) => new Error("taken")),
        duplicateOf([orders.reference], (_order: Order) => new Error("taken again")),
    ];
}

class PrimaryKeyTranslationRepository extends LinesOrderRepository
{
    protected override readonly parts = linesOver(orderLines, orderLines.orderId);
    protected override readonly duplicates = [duplicateOf(orders.id, (_order: Order) => new Error("taken"))];
}

class PlainLinesRepository extends AggregateRepository<typeof orders, PlainLineOrder, { readonly lines: PlainLine[] }>
{
    protected readonly table = orders;
    protected override readonly parts = parts(orders, {
        lines: ownsMany(orderLines, {
            via: orderLines.orderId,
            children: (order: PlainLineOrder) => order.lines,
            toDomain: (row) => new PlainLine(row.sku),
            toRow: (line) => ({ sku: line.sku, quantity: 1 }),
        }),
    });

    protected toDomain(row: InferRow<typeof orders>, orderParts: { readonly lines: PlainLine[] }): PlainLineOrder
    {
        return PlainLineOrder.reconstitute(row.id, orderParts.lines);
    }

    protected toRow(_order: PlainLineOrder): InferInsert<typeof orders>
    {
        return { reference: "R-PLAIN", note: "" };
    }
}

class PairRepository extends AggregateRepository<typeof pairs, Pair>
{
    protected readonly table = pairs;

    protected toDomain(row: InferRow<typeof pairs>): Pair
    {
        return Pair.reconstitute(row.a, row.b);
    }

    protected toRow(pair: Pair): InferInsert<typeof pairs>
    {
        return { a: pair.a, b: pair.b, label: "" };
    }
}

class BigRootRepository extends AggregateRepository<typeof bigRoots, BigRoot>
{
    protected readonly table = bigRoots;

    protected toDomain(row: InferRow<typeof bigRoots>): BigRoot
    {
        return BigRoot.create(row.label);
    }

    protected toRow(root: BigRoot): InferInsert<typeof bigRoots>
    {
        return { label: root.label };
    }
}

class ProductRepository extends AggregateRepository<typeof products, Product>
{
    protected readonly table = products;

    protected toDomain(row: InferRow<typeof products>): Product
    {
        return Product.reconstitute(row.id, row.sku);
    }

    protected toRow(product: Product): InferInsert<typeof products>
    {
        return { id: product.getId(), sku: product.sku };
    }
}

// The two mappings below return a property `orders` does not declare.
// The type checker refuses that in an object literal, so each reaches
// the mapping the way such a property does in an app: through a cast,
// as from a spread of a wider object or data typed `any`.

/** An order repository whose `toRow()` misspells `reference` as `refrence`. */
class MisspeltColumnRepository extends AggregateRepository<typeof orders, Order>
{
    protected readonly table = orders;

    protected toDomain(row: InferRow<typeof orders>): Order
    {
        return Order.reconstitute(row.id, row.reference, []);
    }

    protected toRow(order: Order): InferInsert<typeof orders>
    {
        return { refrence: order.getReference(), note: "" } as never;
    }
}

/** An order repository whose lines' `toRow()` returns a `colour` the line table does not declare. */
class UndeclaredPartColumnRepository extends LinesOrderRepository
{
    protected override readonly parts = parts(orders, {
        lines: ownsMany(orderLines, {
            via: orderLines.orderId,
            children: (order: Order) => order.getLines(),
            toDomain: (row) => OrderLine.reconstitute(row.id, row.sku),
            toRow: (line) => ({ sku: line.getSku(), quantity: 1, colour: "SENTINEL-COLOUR-4471" }) as never,
        }),
    });
}

/**
 * A composite key holding a generated column: staging a new note reads
 * its key from the mapping, to refuse one that already carries a key
 * the database generates.
 */
const tenantNotes = table(
    "tenant_notes",
    { tenantId: integer(), id: integer().identity(), body: text() },
    { primaryKey: ["tenantId", "id"] }
);

class TenantNote extends AggregateRoot<string>
{
    public readonly tenantId: number;
    public readonly body: string;

    private constructor(identity: Identity<string>, tenantId: number, body: string)
    {
        super(identity);
        this.tenantId = tenantId;
        this.body = body;
    }

    public static create(tenantId: number, body: string): TenantNote
    {
        return new TenantNote(Identity.pending(), tenantId, body);
    }
}

/** A tenant-note repository whose `toRow()` returns a `colour` `tenant_notes` does not declare. */
class UndeclaredCompositeColumnRepository extends AggregateRepository<typeof tenantNotes, TenantNote>
{
    protected readonly table = tenantNotes;

    protected toDomain(row: InferRow<typeof tenantNotes>): TenantNote
    {
        return TenantNote.create(row.tenantId, row.body);
    }

    protected toRow(note: TenantNote): InferInsert<typeof tenantNotes>
    {
        return { tenantId: note.tenantId, body: note.body, colour: "red" } as never;
    }
}

/** What `read` raises inside a request scope; `null` when it succeeds. */
async function readRefusalOf(read: () => Promise<unknown>): Promise<unknown>
{
    return await runInTestRequestScope(async () =>
    {
        try
        {
            await read();

            return null;
        }
        catch (refusal)
        {
            return refusal;
        }
    });
}

/** A repository the case stages through, and the object it stages. */
type RefusalCase = {
    readonly repository: { stage(stagedObject: never): void };
    readonly stagedObject: object;
};

const boundDatabases: FakeOrmDatabase[] = [];

function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind();

    boundDatabases.push(database);

    return database;
}

/**
 * What staging, then committing, the case's object raises; `null` when
 * both succeed. The case is built inside the request, as application
 * code builds an entity, since the unit of work tracks only objects that
 * belong to their request.
 */
async function refusalOf(buildCase: () => RefusalCase, database: FakeOrmDatabase): Promise<unknown>
{
    return await runInTestRequestScope(async () =>
    {
        const refusalCase = buildCase();

        try
        {
            refusalCase.repository.stage(refusalCase.stagedObject as never);
            await database.engine.commit();

            return null;
        }
        catch (refusal)
        {
            return refusal;
        }
    });
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("declarations the commit could not rely on are refused when the repository is first used", () => {
    test.each<[string, () => RefusalCase, string]>([
        ["an owner without a one-column primary key", () => ({ repository: new CompositeOwnerRepository(), stagedObject: Pair.create("a", "b") }), "does not have a one-column primary key"],
        ["a nullable via column", () => ({ repository: new NullableViaRepository(), stagedObject: Order.create("R-1") }), "is nullable, and a part always has an owner"],
        ["a via column of a type the ORM does not key rows by", () => ({ repository: new NumericViaRepository(), stagedObject: Order.create("R-1") }), "its via column 'orderId' is a 'numeric' column, which the ORM does not key rows by yet"],
        ["a via column with no foreign key to its owner's key", () => ({ repository: new UnreferencedViaRepository(), stagedObject: Order.create("R-1") }), "has no foreign key to its owner's key"],
        ["a via foreign key checked only at COMMIT", () => ({ repository: new DeferredViaRepository(), stagedObject: Order.create("R-1") }), "is declared deferrable initially deferred"],
        ["a part table whose primary key includes its via column", () => ({ repository: new KeyedByViaRepository(), stagedObject: Order.create("R-1") }), "has a primary key that includes its via column"],
        ["a part table on another connection than its owner's", () => ({ repository: new OtherConnectionRepository(), stagedObject: Order.create("R-1") }), "is on connection 'other'"],
        ["a via column of another table", () => ({ repository: new ViaOfAnotherTableRepository(), stagedObject: Order.create("R-1") }), "is not a column of the part's own table"],
        ["parts declared over another table than the repository's", () => ({ repository: new PartsOverAnotherTableRepository(), stagedObject: Order.create("R-1") }), "declared for another table than its own"],
        ["a duplicateOf() over columns no declared key covers", () => ({ repository: new UndeclaredKeyTranslationRepository(), stagedObject: Order.create("R-1") }), "covers exactly"],
        ["a duplicateOf() over another table's column", () => ({ repository: new AnotherTablesColumnTranslationRepository(), stagedObject: Order.create("R-1") }), "is not a column of the repository's own table"],
        ["two duplicateOf() over one key", () => ({ repository: new TwiceTranslatedKeyRepository(), stagedObject: Order.create("R-1") }), "two duplicateOf() declarations name the unique key"],
    ])("%s is refused, naming the fix, before any SQL", async (_label, buildCase, expectedPhrase) => {
        const database = bindDatabase();
        const refusal = await refusalOf(buildCase, database);

        expect(refusal).toBeInstanceOf(RepositoryDefinitionError);
        expect((refusal as Error).message).toContain(expectedPhrase);
        expect(database.statements()).toEqual([]);
    });

    test("a duplicateOf() over the primary key names a declared key, so it is accepted", async () => {
        const database = bindDatabase();

        expect(await refusalOf(() => ({ repository: new PrimaryKeyTranslationRepository(), stagedObject: Order.create("R-1") }), database)).toBeNull();
    });
});

describe("before the Database module's boot", () => {
    // A repository with parts reads the default connection's name as it
    // checks its parts; nothing is bound yet, and the refusal must name
    // what the caller used — a repository — not DB.* or db().
    test("an aggregate repository with parts is refused with the unit of work's message, not the database manager's", async () => {
        let refusal: unknown = null;

        try
        {
            await new OrderRepository().find(1);
        }
        catch (thrown)
        {
            refusal = thrown;
        }

        expect(refusal).toBeInstanceOf(GlobalServiceNotBoundError);
        expect((refusal as Error).message).toContain("The unit of work (repositories, commit(), transactional()) was used before");
        expect((refusal as Error).message).not.toContain("DB.* / db()");
    });
});

describe("when the declaration checks run", () => {
    /** What the read raises; `null` when it succeeds. */
    async function readFailureOf(read: () => Promise<unknown>): Promise<unknown>
    {
        try
        {
            await read();

            return null;
        }
        catch (failure)
        {
            return failure;
        }
    }

    // Regression: the checks live in the binding, which was built only
    // once a read tracked a row, so a read over no rows, or outside any
    // request scope, let a misdeclared repository pass until its first
    // write.
    test.each([
        ["over a table with no rows", true],
        ["outside any request scope", false],
    ] as const)("a read %s is refused too, before it sends any SQL", async (_case, runsInRequestScope) => {
        const database = bindDatabase();
        const repository = new UndeclaredKeyTranslationRepository();
        const read = async (): Promise<unknown> => await repository.all();
        const failure = await readFailureOf(runsInRequestScope ? async () => await runInTestRequestScope(read) : read);

        expect(failure).toBeInstanceOf(RepositoryDefinitionError);
        expect((failure as Error).message).toContain("covers exactly");
        expect(database.statements()).toEqual([]);
    });

    test.each([
        ["find()", (repository: UndeclaredKeyTranslationRepository) => repository.find(1)],
        ["findOrFail()", (repository: UndeclaredKeyTranslationRepository) => repository.findOrFail(1)],
        ["findMany()", (repository: UndeclaredKeyTranslationRepository) => repository.findMany([1, 2])],
        ["findMany() of no keys, which sends no query", (repository: UndeclaredKeyTranslationRepository) => repository.findMany([])],
    ] as const)("%s is refused before it sends any SQL", async (_case, read) => {
        const database = bindDatabase();
        const failure = await readFailureOf(async () => await runInTestRequestScope(async () => await read(new UndeclaredKeyTranslationRepository())));

        expect(failure).toBeInstanceOf(RepositoryDefinitionError);
        expect(database.statements()).toEqual([]);
    });

    test("a query() is refused when it is built, before it is run", () => {
        bindDatabase();

        expect(() => new UndeclaredKeyTranslationRepository().query()).toThrow(RepositoryDefinitionError);
    });
});

describe("a stored row with no value in its key column is refused, however it is read", () => {
    // Such a row means the table in the database lacks the key its
    // declaration names; the read refuses it whether or not the request
    // tracks what it loads.
    test.each<[string, readonly [string, DatabaseRow][]]>([
        ["a root's row", [["orders", { id: null, reference: "R-1", note: "" }]]],
        ["a part's row", [["orders", { id: 1, reference: "R-1", note: "" }], ["order_lines", { id: null, order_id: 1, sku: "SKU-1", quantity: 1 }]]],
    ])("%s, inside a request scope and outside one, naming the table and the empty column", async (_description, storedRows) => {
        const database = bindDatabase();

        for (const [tableName, storedRow] of storedRows)
        {
            database.hold(tableName, [storedRow]);
        }

        const repository = new OrderRepository();
        const readAll = async (): Promise<unknown> => await repository.all();
        const refusals = [
            await readAll().then(() => null, (refusal: unknown) => refusal),
            await readRefusalOf(readAll),
        ];
        const tableName = storedRows.at(-1)?.[0];

        for (const refusal of refusals)
        {
            expect(refusal).toBeInstanceOf(RepositoryDefinitionError);
            expect((refusal as Error).message).toContain(`a row read from table '${tableName}' has no value in its primary-key column 'id'`);
        }
    });
});

describe("new entities the database could not hand a key to are refused at the commit", () => {
    test.each<[string, () => RefusalCase, string]>([
        ["a new part that does not extend Entity, over a key the database generates", () => ({ repository: new PlainLinesRepository(), stagedObject: PlainLineOrder.create([new PlainLine("p")]) }), "does not extend Entity"],
        ["a pending id over a composite primary key", () => ({ repository: new PairRepository(), stagedObject: Pair.create("a", "b") }), "has a composite primary key"],
        ["a pending id over a key column read as a bigint", () => ({ repository: new BigRootRepository(), stagedObject: BigRoot.create("big") }), "is not read as a string or a number"],
        ["a pending id over a key column the database does not fill", () => ({ repository: new ProductRepository(), stagedObject: Product.createWithoutId("p") }), "neither generated nor given a default"],
    ])("%s is refused, naming the fix, before any SQL", async (_label, buildCase, expectedPhrase) => {
        const database = bindDatabase();
        const refusal = await refusalOf(buildCase, database);

        expect(refusal).toBeInstanceOf(RepositoryDefinitionError);
        expect((refusal as Error).message).toContain(expectedPhrase);
        expect(database.statements()).toEqual([]);
    });
});

describe("a toRow() returning a property its table does not declare is refused at the mapping", () => {
    test("a new root's mapping is refused at its first commit, naming the repository and the property, before any SQL", async () => {
        const database = bindDatabase();
        const refusal = await refusalOf(() => ({ repository: new MisspeltColumnRepository(), stagedObject: Order.create("R-SENTINEL-9182") }), database);

        expect(refusal).toBeInstanceOf(RepositoryDefinitionError);
        expect((refusal as RepositoryDefinitionError).repositoryName).toBe("MisspeltColumnRepository");
        expect((refusal as Error).message).toContain("returns 'refrence', which its table does not declare as a column");
        expect((refusal as Error).message).toContain("an entity of class 'Order' (table 'orders')");
        expect((refusal as Error).message).not.toContain("R-SENTINEL-9182");
        expect(database.statements()).toEqual([]);
    });

    // Regression: the builder refused such a property only when a
    // statement sent it, so a loaded root whose mapping returned one
    // committed cleanly while the property's value stayed the same, and
    // the misspelling surfaced only once that value changed.
    test("a loaded root's mapping is refused as the row is read, so the property never rides along unseen", async () => {
        const database = bindDatabase().hold("orders", [{ id: 1, reference: "R-1", note: "" }]);
        const refusal = await readRefusalOf(async () => await new MisspeltColumnRepository().find(1));

        expect(refusal).toBeInstanceOf(RepositoryDefinitionError);
        expect((refusal as Error).message).toContain("returns 'refrence'");
        expect(database.writeStatements()).toEqual([]);
    });

    test("a part's mapping is refused as its row is read, naming the part's class and table, never the value", async () => {
        const database = bindDatabase()
            .hold("orders", [{ id: 1, reference: "R-1", note: "" }])
            .hold("order_lines", [{ id: 11, order_id: 1, sku: "A", quantity: 1 }]);
        const refusal = await readRefusalOf(async () => await new UndeclaredPartColumnRepository().find(1));

        expect(refusal).toBeInstanceOf(RepositoryDefinitionError);
        expect((refusal as RepositoryDefinitionError).repositoryName).toBe("UndeclaredPartColumnRepository");
        expect((refusal as Error).message).toContain("an entity of class 'OrderLine' (table 'order_lines')");
        expect((refusal as Error).message).toContain("returns 'colour', which its table does not declare as a column");
        expect((refusal as Error).message).not.toContain("SENTINEL-COLOUR-4471");
        expect(database.writeStatements()).toEqual([]);
    });

    test("over a composite key with a generated column, whose key staging reads from the mapping, the refusal fires at stage()", async () => {
        const database = bindDatabase();

        const refusal = await runInTestRequestScope(() =>
        {
            try
            {
                new UndeclaredCompositeColumnRepository().stage(TenantNote.create(7, "b"));

                return null;
            }
            catch (stagingRefusal)
            {
                return stagingRefusal;
            }
        });

        expect(refusal).toBeInstanceOf(RepositoryDefinitionError);
        expect((refusal as Error).message).toContain("returns 'colour'");
        expect(database.statements()).toEqual([]);
    });

    test("a mapping that returns only declared columns is untouched: the order and its line load and commit as before", async () => {
        const database = bindDatabase()
            .hold("orders", [{ id: 1, reference: "R-1", note: "" }])
            .hold("order_lines", [{ id: 11, order_id: 1, sku: "A", quantity: 1 }]);
        const repository = new PrimaryKeyTranslationRepository();

        const loadedReference = await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(1);
            await database.engine.commit();

            return order.getReference();
        });

        expect(loadedReference).toBe("R-1");
        expect(database.writeStatements()).toEqual([]);
    });
});
