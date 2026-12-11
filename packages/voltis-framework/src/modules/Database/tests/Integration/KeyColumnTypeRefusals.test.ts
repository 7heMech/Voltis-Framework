import { afterEach, describe, expect, test } from "bun:test";

import { RepositoryDefinitionError } from "#voltis/modules/Database/Errors/RepositoryDefinitionError";
import { belongsTo } from "#voltis/modules/Database/Orm/Helpers/belongsTo";
import { belongsToMany } from "#voltis/modules/Database/Orm/Helpers/belongsToMany";
import { hasMany } from "#voltis/modules/Database/Orm/Helpers/hasMany";
import { relations } from "#voltis/modules/Database/Orm/Helpers/relations";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { numeric } from "#voltis/modules/Database/Schema/Helpers/numeric";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * A key the ORM tracks and writes by its decoded value must name one
 * stored value. A repository refuses, at its first use and before any
 * SQL, a primary key or a relation key of a type that cannot promise
 * it — a timestamp, which decodes to milliseconds while the server
 * stores microseconds, or `numeric`, which writes one value in several
 * ways — rather than take one row for another.
 */

const readings = table("readings", { takenAt: timestamptz().primaryKey(), reading: text() });
const sensorReadings = table("sensor_readings", { sensorId: integer(), amount: numeric(), reading: text() }, { primaryKey: ["sensorId", "amount"] });
const prices = table("prices", { id: idPrimaryKey(), amount: numeric().unique(), label: text() });
const orders = table("orders", { id: idPrimaryKey(), amount: numeric().references((): ReferencedColumn => prices.amount), note: text() });
const tags = table("tags", { id: idPrimaryKey(), name: text() });
const priceTags = table("price_tags", {
    id: idPrimaryKey(),
    priceAmount: numeric().references((): ReferencedColumn => prices.amount),
    tagId: foreignId((): ReferencedColumn => tags.id),
});

// Supported keys on both sides, with only the related table's foreign
// key, or only a pivot column, of an unsupported type.
const priceNotes = table("price_notes", { id: idPrimaryKey(), priceId: numeric().references((): ReferencedColumn => prices.id), note: text() });
const numericPriceTags = table("numeric_price_tags", {
    id: idPrimaryKey(),
    priceId: numeric().references((): ReferencedColumn => prices.id),
    tagId: foreignId((): ReferencedColumn => tags.id),
});

class PriceByIdRepository extends TableRepository<typeof prices>
{
    protected readonly table = prices;
    public readonly relations = relations(prices, {
        notes: hasMany(priceNotes, priceNotes.priceId),
        tags: belongsToMany(tags, numericPriceTags),
    });
}

class ReadingRepository extends TableRepository<typeof readings>
{
    protected readonly table = readings;
}

class SensorReadingRepository extends TableRepository<typeof sensorReadings>
{
    protected readonly table = sensorReadings;
}

class OrderRepository extends TableRepository<typeof orders>
{
    protected readonly table = orders;
    public readonly relations = relations(orders, { price: belongsTo(prices, orders.amount) });
}

class PriceRepository extends TableRepository<typeof prices>
{
    protected readonly table = prices;
    public readonly relations = relations(prices, {
        orders: hasMany(orders, orders.amount),
        tags: belongsToMany(tags, priceTags),
    });
}

const boundDatabases: FakeOrmDatabase[] = [];

function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind()
        .hold("orders", [{ id: 1, amount: "9.99", note: "first" }])
        .hold("prices", [{ id: 1, amount: "9.99", label: "low" }]);

    boundDatabases.push(database);

    return database;
}

afterEach(async () => {
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("a primary key of a type the ORM does not key rows by", () => {
    test.each<[string, (repository: ReadingRepository) => unknown]>([
        ["all()", async (repository) => await repository.all()],
        ["find()", async (repository) => await repository.find("2026-11-02T09:00:00Z" as never)],
        ["query()", (repository) => repository.query()],
        ["stage()", (repository) => repository.stage(repository.make({ takenAt: "2026-11-02T09:00:00Z" as never, reading: "9" }))],
    ])("is refused at %s, naming the column, its type and the way round it, before any SQL", async (_description, useRepository) => {
        const database = bindDatabase();

        const refusal = await runInTestRequestScope(async () => await FailureCapture.rejection(async () => await useRepository(new ReadingRepository()), RepositoryDefinitionError));

        expect(refusal.message).toContain("The repository 'ReadingRepository' cannot work as declared");
        expect(refusal.message).toContain("the primary-key column 'takenAt' of table 'readings' is a 'timestamptz' column");
        expect(refusal.message).toContain("read and write it through the query builder");
        expect(database.statements()).toEqual([]);
    });

    test("one such column in a composite key refuses the key, naming that column", async () => {
        const database = bindDatabase();

        const refusal = await runInTestRequestScope(async () => await FailureCapture.rejection(async () => await new SensorReadingRepository().all(), RepositoryDefinitionError));

        expect(refusal.message).toContain("the primary-key column 'amount' of table 'sensor_readings' is a 'numeric' column");
        expect(database.statements()).toEqual([]);
    });
});

describe("a relation that matches rows on a column of a type the ORM does not key rows by", () => {
    test.each<[string, () => Promise<unknown>, string]>([
        ["a belongsTo() through such a foreign key", async () => await new OrderRepository().query().with(new OrderRepository().relations.price).get(), "its key column 'orders.amount'"],
        ["a hasMany() matched on such a column", async () => await new PriceRepository().query().with(new PriceRepository().relations.orders).get(), "its key column 'prices.amount'"],
        ["a belongsToMany() whose pivot matches on such a column", async () => await new PriceRepository().query().with(new PriceRepository().relations.tags).get(), "its key column 'prices.amount'"],
    ])("%s is refused when it is loaded, naming the relation and the column, before any SQL", async (_description, load, namedColumn) => {
        const database = bindDatabase();

        const refusal = await runInTestRequestScope(async () => await FailureCapture.rejection(load, RepositoryDefinitionError));

        expect(refusal.message).toContain(namedColumn);
        expect(refusal.message).toContain("is a 'numeric' column, which the ORM does not key rows by yet");
        expect(database.statements()).toEqual([]);
    });

    test.each<[string, (repository: PriceByIdRepository) => Promise<unknown>, string]>([
        ["a hasMany() whose related table's foreign key is of such a type", async (repository) => await repository.query().with(repository.relations.notes).get(), "its key column 'price_notes.priceId'"],
        ["a belongsToMany() whose pivot column is of such a type", async (repository) => await repository.query().with(repository.relations.tags).get(), "its key column 'numeric_price_tags.priceId'"],
    ])("%s is refused though the keys it references are supported", async (_description, load, namedColumn) => {
        const database = bindDatabase();

        const refusal = await runInTestRequestScope(async () => await FailureCapture.rejection(async () => await load(new PriceByIdRepository()), RepositoryDefinitionError));

        expect(refusal.message).toContain(`${namedColumn} is a 'numeric' column`);
        expect(database.statements()).toEqual([]);
    });

    test("a relation filter is refused the same way, since it matches on the same keys", async () => {
        const database = bindDatabase();
        const repository = new OrderRepository();

        const refusal = await runInTestRequestScope(async () => await FailureCapture.rejection(
            async () => await repository.query().whereHas(repository.relations.price).get(),
            RepositoryDefinitionError
        ));

        expect(refusal.message).toContain("the relation 'price' — its key column 'orders.amount' is a 'numeric' column");
        expect(database.statements()).toEqual([]);
    });
});
