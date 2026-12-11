import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { ImmutableColumnChangedError } from "#voltis/modules/Database/Errors/ImmutableColumnChangedError";
import { belongsTo } from "#voltis/modules/Database/Orm/Helpers/belongsTo";
import { belongsToMany } from "#voltis/modules/Database/Orm/Helpers/belongsToMany";
import { hasMany } from "#voltis/modules/Database/Orm/Helpers/hasMany";
import { hasOne } from "#voltis/modules/Database/Orm/Helpers/hasOne";
import { relations } from "#voltis/modules/Database/Orm/Helpers/relations";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { bytea } from "#voltis/modules/Database/Schema/Helpers/bytea";
import { date } from "#voltis/modules/Database/Schema/Helpers/date";
import { enumType } from "#voltis/modules/Database/Schema/Helpers/enumType";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { jsonb } from "#voltis/modules/Database/Schema/Helpers/jsonb";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveUnitOfWork } from "#voltis/modules/Testing/Internal/Database/LiveUnitOfWork";
import { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { MutableRow } from "#voltis/modules/Database/Orm/Types/MutableRow";

type JsonKey = string | number | boolean;
type KeyDocument = { readonly [key: string]: string | { readonly [key: string]: string } };
type NumberKey = { readonly n: number | null };

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "scalar_keys" });
const records = table("records", { id: jsonb<JsonKey>().primaryKey(), body: text() });
const binaryRecords = table("binary_records", { id: bytea().primaryKey(), body: text() });
const compositeRecords = table("composite_records", { tenant: text(), id: jsonb<JsonKey>(), body: text() }, { primaryKey: ["tenant", "id"] });
const children = table("children", {
    id: integer().primaryKey(),
    ownerId: jsonb<JsonKey>().references((): ReferencedColumn => records.id),
    body: text(),
});
const groups = table("groups", { id: jsonb<JsonKey>().primaryKey(), body: text() });
const memberships = table("memberships", {
    id: integer().primaryKey(),
    ownerId: jsonb<JsonKey>().references((): ReferencedColumn => records.id),
    groupId: jsonb<JsonKey>().references((): ReferencedColumn => groups.id),
});

const documentRecords = table("document_records", { id: jsonb<KeyDocument>().primaryKey(), body: text() });
const documentChildren = table("document_children", {
    id: integer().primaryKey(),
    ownerId: jsonb<KeyDocument>().references((): ReferencedColumn => documentRecords.id),
    body: text(),
});

const numberRecords = table("number_records", { id: jsonb<NumberKey>().primaryKey(), body: text() });
const numberChildren = table("number_children", {
    id: integer().primaryKey(),
    ownerId: jsonb<NumberKey>().references((): ReferencedColumn => numberRecords.id),
    body: text(),
});

class NumberRepository extends TableRepository<typeof numberRecords>
{
    protected readonly table = numberRecords;
    public readonly relations = relations(numberRecords, { children: hasMany(numberChildren, numberChildren.ownerId) });
}

class NumberChildRepository extends TableRepository<typeof numberChildren>
{
    protected readonly table = numberChildren;
    public readonly relations = relations(numberChildren, { owner: belongsTo(numberRecords, numberChildren.ownerId) });
}

const dailyNotes = table("daily_notes", { day: date().primaryKey(), body: text() });
const dayEntries = table("day_entries", {
    id: integer().primaryKey(),
    day: date().references((): ReferencedColumn => dailyNotes.day),
    body: text(),
});
const sensorDays = table("sensor_days", { sensorId: integer(), day: date(), reading: text() }, { primaryKey: ["sensorId", "day"] });
const keyStatus = enumType("key_status", ["active", "Active", "archived"]);
const statusNotes = table("status_notes", { status: keyStatus.primaryKey(), body: text() });

class DailyNoteRepository extends TableRepository<typeof dailyNotes>
{
    protected readonly table = dailyNotes;
    public readonly relations = relations(dailyNotes, { entries: hasMany(dayEntries, dayEntries.day) });
}

class DayEntryRepository extends TableRepository<typeof dayEntries>
{
    protected readonly table = dayEntries;
    public readonly relations = relations(dayEntries, { note: belongsTo(dailyNotes, dayEntries.day) });
}

class SensorDayRepository extends TableRepository<typeof sensorDays>
{
    protected readonly table = sensorDays;
}

class StatusNoteRepository extends TableRepository<typeof statusNotes>
{
    protected readonly table = statusNotes;
}

class JsonRepository extends TableRepository<typeof records>
{
    protected readonly table = records;
    public readonly relations = relations(records, {
        children: hasMany(children, children.ownerId),
        child: hasOne(children, children.ownerId),
        groups: belongsToMany(groups, memberships),
    });
}

class BinaryRepository extends TableRepository<typeof binaryRecords>
{
    protected readonly table = binaryRecords;
}

class CompositeRepository extends TableRepository<typeof compositeRecords>
{
    protected readonly table = compositeRecords;
}

class DocumentRepository extends TableRepository<typeof documentRecords>
{
    protected readonly table = documentRecords;
    public readonly relations = relations(documentRecords, { children: hasMany(documentChildren, documentChildren.ownerId) });
}

class DocumentChildRepository extends TableRepository<typeof documentChildren>
{
    protected readonly table = documentChildren;
    public readonly relations = relations(documentChildren, { owner: belongsTo(documentRecords, documentChildren.ownerId) });
}

class ChildRepository extends TableRepository<typeof children>
{
    protected readonly table = children;
    public readonly relations = relations(children, { owner: belongsTo(records, children.ownerId) });
}

const boundUnitsOfWork: LiveUnitOfWork[] = [];

function bindUnitOfWork(): LiveUnitOfWork
{
    const unitOfWork = LiveUnitOfWork.bind(harness, { applicationName: "voltis-live-scalar-keys", withEncryption: false });

    boundUnitsOfWork.push(unitOfWork);

    return unitOfWork;
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw(`
        create table records (id jsonb primary key, body text not null);
        create table document_records (id jsonb primary key, body text not null);
        create table daily_notes (day date primary key, body text not null);
        create table day_entries (id integer primary key, day date not null references daily_notes (day), body text not null);
        create table sensor_days (sensor_id integer not null, day date not null, reading text not null, primary key (sensor_id, day));
        create type key_status as enum ('active', 'Active', 'archived');
        create table status_notes (status key_status primary key, body text not null);
        create table number_records (id jsonb primary key, body text not null);
        create table number_children (id integer primary key, owner_id jsonb not null references number_records (id), body text not null);
        create table document_children (id integer primary key, owner_id jsonb not null references document_records (id), body text not null);
        create table binary_records (id bytea primary key, body text not null);
        create table composite_records (tenant text not null, id jsonb not null, body text not null, primary key (tenant, id));
        create table children (id integer primary key, owner_id jsonb not null references records (id), body text not null);
        create table groups (id jsonb primary key, body text not null);
        create table memberships (
            id integer primary key,
            owner_id jsonb not null references records (id),
            group_id jsonb not null references groups (id)
        );
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw("truncate memberships, children, groups, records, binary_records, composite_records, document_children, document_records, number_children, number_records, day_entries, daily_notes, sensor_days, status_notes");
});

afterEach(async () => {
    for (const unitOfWork of boundUnitsOfWork.splice(0))
    {
        await unitOfWork.release();
    }
});

afterAll(async () => {
    await harness.stop();
});

describe("scalar key identities against voltis_test", () => {
    liveTest.each([
        [1, "1"], ["1", 1], [true, "true"], ["true", true],
    ] as const)("JSON keys %p and %p select their own rows with either a cold or warm identity map", async (firstKey, secondKey) => {
        const unitOfWork = bindUnitOfWork();
        const repository = new JsonRepository();

        await harness.adminExecute("insert into records values ($1::jsonb, 'first'), ($2::jsonb, 'second')", [JSON.stringify(firstKey), JSON.stringify(secondKey)]);

        // Outside a request both lookups reach PostgreSQL, establishing
        // the same answer that the warm identity map must preserve.
        expect((await repository.findOrFail(firstKey)).body).toBe("first");
        expect((await repository.findOrFail(secondKey)).body).toBe("second");

        await unitOfWork.inRequest(async () =>
        {
            const first = await repository.findOrFail(firstKey);
            const second = await repository.findOrFail(secondKey);

            expect(first.body).toBe("first");
            expect(second.body).toBe("second");
            expect(second).not.toBe(first);
            expect(await repository.findOrFail(firstKey)).toBe(first);
            expect(await repository.findOrFail(secondKey)).toBe(second);
            const batch = await repository.findMany([firstKey, secondKey]);

            expect(batch).toHaveLength(2);
            expect(batch).toContain(first);
            expect(batch).toContain(second);
        });

        await unitOfWork.inRequest(async () =>
        {
            const batch = await repository.findMany([firstKey, secondKey]);

            expect(batch.map((row) => row.body).sort()).toEqual(["first", "second"]);
            expect(batch[0]).not.toBe(batch[1]);
        });
    });

    liveTest.each([false, true])("binary bytes and valid bytea text stay distinct when text loads first: %p", async (textFirst) => {
        const unitOfWork = bindUnitOfWork();
        const repository = new BinaryRepository();

        await harness.adminExecuteRaw("insert into binary_records values (decode('31', 'hex'), 'binary'), (decode('3331', 'hex'), 'text')");

        await unitOfWork.inRequest(async () =>
        {
            // bytea's declared input type is bytes; untyped callers can
            // also supply PostgreSQL's valid text input spellings.
            const firstKey = textFirst ? "31" : new Uint8Array([0x31]);
            const secondKey = textFirst ? new Uint8Array([0x31]) : "31";
            const first = await repository.findOrFail(firstKey as never);
            const second = await repository.findOrFail(secondKey as never);

            expect(first.body).toBe(textFirst ? "text" : "binary");
            expect(second.body).toBe(textFirst ? "binary" : "text");
            expect(second).not.toBe(first);
            expect(await repository.findOrFail("\\x31" as never)).toBe(textFirst ? second : first);
            expect(await repository.findOrFail("\\061" as never)).toBe(textFirst ? second : first);
            expect(await repository.findMany([new Uint8Array([0x31]), "31"] as never)).toHaveLength(2);
        });
    });

    liveTest("JSON keys insert together, match RETURNING, update independently and delete in one batch", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new JsonRepository();

        await unitOfWork.inRequest(async () =>
        {
            const values: readonly JsonKey[] = [1, "1", true, "true"];
            const rows = values.map((id) => repository.make({ id: id, body: JSON.stringify(id) }));

            rows.forEach((row) => repository.stage(row));
            await unitOfWork.engine.commit();

            for (const row of rows)
            {
                expect(await repository.findOrFail(row.id)).toBe(row);
                row.body = `edited ${row.body}`;
                repository.stage(row);
            }

            await unitOfWork.engine.commit();
            expect((await harness.adminExecute("select count(*)::int as edited from records where body like 'edited %'")).rows).toEqual([{ edited: 4 }]);
            rows.forEach((row) => repository.remove(row));
            await unitOfWork.engine.commit();
            rows.forEach((row) => expect(unitOfWork.engine.isTracked(row)).toBe(false));
        });

        expect((await harness.adminExecute("select count(*)::int as remaining from records")).rows).toEqual([{ remaining: 0 }]);
    });

    liveTest.each([
        ["\\x31", [0x31]],
        ["\\x 31\tAB\n", [0x31, 0xab]],
        ["\\061", [0x31]],
        ["\\377\\000", [255, 0]],
        ["\\\\", [0x5c]],
        ["é🙂", [...Buffer.from("é🙂", "utf8")]],
        ["", []],
    ] as const)("bytea spelling %p agrees with PostgreSQL before and after a row is cached", async (spelling, octets) => {
        const unitOfWork = bindUnitOfWork();
        const repository = new BinaryRepository();
        const bytes = new Uint8Array(octets);

        await harness.adminExecute("insert into binary_records values ($1, 'target')", [bytes]);
        expect((await harness.adminExecute("select encode($1::bytea, 'hex') as hex", [spelling])).rows)
            .toEqual([{ hex: Buffer.from(bytes).toString("hex") }]);

        await unitOfWork.inRequest(async () =>
        {
            const cold = await repository.findOrFail(spelling as never);

            expect(cold.id).toEqual(bytes);
            expect(await repository.findOrFail(bytes)).toBe(cold);
            expect(await repository.findOrFail(spelling as never)).toBe(cold);
        });
    });

    liveTest("bytea text inputs match the exact bytes returned by an INSERT without colliding with another planned row", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new BinaryRepository();

        await unitOfWork.inRequest(async () =>
        {
            const binary = repository.make({ id: new Uint8Array([0x31]), body: "binary" });
            const textual = repository.make({ id: "31" as never, body: "text" });

            repository.stage(binary);
            repository.stage(textual);
            await unitOfWork.engine.commit();
            expect(await repository.findOrFail(new Uint8Array([0x31]))).toBe(binary);
            expect(await repository.findOrFail(new Uint8Array([0x33, 0x31]))).toBe(textual);
        });
    });

    liveTest("scalar types stay distinct inside composite keys through INSERT and lookup", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new CompositeRepository();

        await unitOfWork.inRequest(async () =>
        {
            const numeric = repository.make({ tenant: "one", id: 1, body: "numeric" });
            const textual = repository.make({ tenant: "one", id: "1", body: "textual" });

            repository.stage(numeric);
            repository.stage(textual);
            await unitOfWork.engine.commit();
            expect(await repository.findOrFail({ tenant: "one", id: 1 })).toBe(numeric);
            expect(await repository.findOrFail({ tenant: "one", id: "1" })).toBe(textual);
            const batch = await repository.findMany([{ tenant: "one", id: 1 }, { tenant: "one", id: "1" }]);

            expect(batch).toHaveLength(2);
            expect(batch).toContain(numeric);
            expect(batch).toContain(textual);
        });
    });

    liveTest("changing only a JSON key's primitive type cannot bypass the immutable-key check", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new JsonRepository();

        await harness.adminExecuteRaw(`insert into records values ('1', 'numeric'), ('"1"', 'textual')`);

        await unitOfWork.inRequest(async () =>
        {
            const row = await repository.findOrFail(1);

            row.id = "1";
            row.body = "edited numeric";
            repository.stage(row);

            const refusal = await FailureCapture.rejection(async () => await unitOfWork.engine.commit(), ImmutableColumnChangedError);

            expect([refusal.tableName, refusal.columnName, refusal.columnKind]).toEqual(["records", "id", "primary-key"]);
            expect((await harness.adminExecute("select body from records order by body")).rows).toEqual([{ body: "numeric" }, { body: "textual" }]);
            row.id = 1;
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select body from records order by body")).rows).toEqual([{ body: "edited numeric" }, { body: "textual" }]);
    });

    liveTest("all relation kinds attach JSON keys by type, including pivot matching and key-list deduplication", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new JsonRepository();
        const childRepository = new ChildRepository();

        await harness.adminExecuteRaw(`
            insert into records values ('1', 'numeric'), ('"1"', 'textual'), ('true', 'boolean'), ('"true"', 'textual boolean');
            insert into groups select * from records;
            insert into children values (1, '1', 'numeric child'), (2, '"1"', 'textual child'),
                (3, 'true', 'boolean child'), (4, '"true"', 'textual boolean child');
            insert into memberships select id, owner_id, owner_id from children;
        `);

        await unitOfWork.inRequest(async () =>
        {
            const owners = await repository.query().with(repository.relations.children, repository.relations.child, repository.relations.groups).get();

            expect(owners).toHaveLength(4);

            for (const owner of owners)
            {
                expect(owner.children.map((child) => child.body)).toEqual([`${owner.body} child`]);
                expect(owner.child?.body).toBe(`${owner.body} child`);
                expect(owner.groups.map((group) => group.body)).toEqual([owner.body]);
            }

            const loadedChildren = await childRepository.query().with(childRepository.relations.owner).get();

            for (const child of loadedChildren)
            {
                expect(child.owner?.id).toBe(child.ownerId);
                expect(`${child.owner?.body} child`).toBe(child.body);
                expect(child.owner === owners.find((owner) => owner.id === child.ownerId)).toBe(true);
            }
        });
    });
});

// The driver strips an own `__proto__` key, and a `constructor` key
// whose value owns `prototype`, from every document it reads, so a row
// keyed by such a document reads back with the same key as a row keyed
// by what is left of it, though the two are two jsonb values.
describe("JSON keys the decoder strips a key from against voltis_test", () => {
    const pollutedKey = '{"scope": "safe", "__proto__": {"role": "admin"}}';
    const constructedKey = '{"scope": "safe", "constructor": {"prototype": {"role": "admin"}}}';

    async function insertDocumentRows(): Promise<void>
    {
        await harness.adminExecute(
            "insert into document_records (id, body) values ($1::jsonb, 'polluted'), ($2::jsonb, 'constructed'), ('{\"scope\": \"safe\"}', 'plain')",
            [pollutedKey, constructedKey]
        );
    }

    liveTest("each stored document is a key of its own for reads and writes, and hands out no stripped key", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new DocumentRepository();

        await insertDocumentRows();

        await unitOfWork.inRequest(async () =>
        {
            const rows = await repository.query().orderBy(documentRecords.body.asc()).get();

            expect(rows.map((row) => row.body)).toEqual(["constructed", "plain", "polluted"]);
            expect(new Set(rows).size).toBe(3);

            for (const row of rows)
            {
                const heldKey: unknown = row.id;

                expect(heldKey).toEqual({ scope: "safe" });
                expect(Object.hasOwn(heldKey as object, "__proto__")).toBe(false);
                expect(Object.hasOwn(heldKey as object, "constructor")).toBe(false);
                row.body = `${row.body} edit`;
                repository.stage(row);
            }

            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select id::text as key, body from document_records order by body")).rows).toEqual([
            { key: constructedKey, body: "constructed edit" },
            { key: '{"scope": "safe"}', body: "plain edit" },
            { key: pollutedKey, body: "polluted edit" },
        ]);
    });

    liveTest("removing a row keyed by a stripped document deletes that row alone", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new DocumentRepository();

        await insertDocumentRows();

        await unitOfWork.inRequest(async () =>
        {
            repository.remove(await repository.query().where(documentRecords.body.eq("polluted")).firstOrFail());
            repository.remove(await repository.query().where(documentRecords.body.eq("constructed")).firstOrFail());
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select body from document_records")).rows).toEqual([{ body: "plain" }]);
    });

    liveTest("relation loads attach by the stored document, from a read and from held objects", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new DocumentRepository();
        const childRepository = new DocumentChildRepository();

        await insertDocumentRows();
        await harness.adminExecute(
            "insert into document_children (id, owner_id, body) values (1, $1::jsonb, 'polluted child'), (2, '{\"scope\": \"safe\"}', 'plain child')",
            [pollutedKey]
        );

        await unitOfWork.inRequest(async () =>
        {
            const owners = await repository.query().with(repository.relations.children).orderBy(documentRecords.body.asc()).get();
            const childrenOf = (loadedOwners: readonly MutableRow<typeof documentRecords>[]): unknown =>
                loadedOwners.map((owner) => Reflect.get(owner, "children").map((child: MutableRow<typeof documentChildren>) => child.body));

            expect(childrenOf(owners)).toEqual([[], ["plain child"], ["polluted child"]]);
            await repository.load(owners, repository.relations.children);
            expect(childrenOf(owners)).toEqual([[], ["plain child"], ["polluted child"]]);

            const loadedChildren = await childRepository.query().with(childRepository.relations.owner).orderBy(documentChildren.id.asc()).get();

            expect(loadedChildren.map((child) => child.owner.body)).toEqual(["polluted", "plain"]);
            await childRepository.load(loadedChildren, childRepository.relations.owner);
            expect(loadedChildren.map((child) => child.owner.body)).toEqual(["polluted", "plain"]);
        });
    });

    liveTest("an INSERT of a document carrying such a key matches the row it returns, and is written again by it", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new DocumentRepository();

        await harness.adminExecuteRaw(`insert into document_records (id, body) values ('{"scope": "safe"}', 'plain')`);

        await unitOfWork.inRequest(async () =>
        {
            // JSON.parse keeps `__proto__` as an own key, as the
            // application's own document may.
            const made = repository.make({ id: JSON.parse(pollutedKey) as KeyDocument, body: "made" });

            repository.stage(made);
            await unitOfWork.engine.commit();

            const stored = repository.persisted(made);

            stored.body = "made edit";
            repository.stage(stored);
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select id::text as key, body from document_records order by body")).rows).toEqual([
            { key: pollutedKey, body: "made edit" },
            { key: '{"scope": "safe"}', body: "plain" },
        ]);
    });
});

// A JSON number decodes to a JavaScript number, which holds about 15
// to 17 significant digits, so a key holding more decodes to a
// neighbour: {"n": 12345678901234567890} to {"n": 12345678901234567000},
// another row's key. Past a double's range a number decodes to
// Infinity, which writes back as null, and below it to 0.
describe("JSON key numbers a JavaScript number cannot hold exactly against voltis_test", () => {
    async function selectNumberRows(): Promise<unknown>
    {
        return (await harness.adminExecute("select id::text as key, body from number_records order by body")).rows;
    }

    liveTest("saving or removing a row keyed by a number past a double's precision writes that row alone, with only that row loaded", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new NumberRepository();

        await harness.adminExecuteRaw(`insert into number_records (id, body) values ('{"n": 12345678901234567890}', 'precise'), ('{"n": 12345678901234567000}', 'rounded')`);

        await unitOfWork.inRequest(async () =>
        {
            const precise = await repository.query().where(numberRecords.body.eq("precise")).firstOrFail();

            precise.body = "precise edit";
            repository.stage(precise);
            await unitOfWork.engine.commit();
        });

        expect(await selectNumberRows()).toEqual([
            { key: '{"n": 12345678901234567890}', body: "precise edit" },
            { key: '{"n": 12345678901234567000}', body: "rounded" },
        ]);

        await unitOfWork.inRequest(async () =>
        {
            repository.remove(await repository.query().where(numberRecords.body.eq("precise edit")).firstOrFail());
            await unitOfWork.engine.commit();
        });

        expect(await selectNumberRows()).toEqual([{ key: '{"n": 12345678901234567000}', body: "rounded" }]);
    });

    liveTest("numbers past a double's precision and range are keys of their own on a read, each written alone", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new NumberRepository();

        await harness.adminExecuteRaw(`insert into number_records (id, body) values
            ('{"n": 12345678901234567890}', 'a precise'), ('{"n": 12345678901234567000}', 'b rounded'),
            ('{"n": 1e400}', 'c huge'), ('{"n": null}', 'd null'),
            ('{"n": 1e-400}', 'e tiny'), ('{"n": 0}', 'f zero')`);

        await unitOfWork.inRequest(async () =>
        {
            const rows = await repository.query().orderBy(numberRecords.body.asc()).get();

            expect(new Set(rows).size).toBe(6);

            for (const row of rows.filter((loadedRow) => ["a precise", "c huge", "e tiny"].includes(loadedRow.body)))
            {
                row.body = `${row.body} edit`;
                repository.stage(row);
            }

            await unitOfWork.engine.commit();
        });

        expect(((await selectNumberRows()) as { readonly body: string }[]).map((row) => row.body))
            .toEqual(["a precise edit", "b rounded", "c huge edit", "d null", "e tiny edit", "f zero"]);
    });

    liveTest("relation loads attach by the stored number, from a read and from held objects", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new NumberRepository();
        const childRepository = new NumberChildRepository();

        await harness.adminExecuteRaw(`
            insert into number_records (id, body) values ('{"n": 12345678901234567890}', 'precise'), ('{"n": 12345678901234567000}', 'rounded');
            insert into number_children (id, owner_id, body) values (1, '{"n": 12345678901234567890}', 'precise child'), (2, '{"n": 12345678901234567000}', 'rounded child');
        `);

        await unitOfWork.inRequest(async () =>
        {
            const owners = await repository.query().with(repository.relations.children).orderBy(numberRecords.body.asc()).get();

            expect(owners.map((owner) => owner.children.map((child) => child.body))).toEqual([["precise child"], ["rounded child"]]);

            const loadedChildren = await childRepository.query().orderBy(numberChildren.id.asc()).get();

            await childRepository.load(loadedChildren, childRepository.relations.owner);
            expect(loadedChildren.map((child) => Reflect.get(child, "owner").body)).toEqual(["precise", "rounded"]);
        });
    });

    liveTest("a key the application inserts with a number a JavaScript number holds is matched to its row, beside a more precise one", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new NumberRepository();

        await harness.adminExecuteRaw(`insert into number_records (id, body) values ('{"n": 12345678901234567890}', 'precise')`);

        await unitOfWork.inRequest(async () =>
        {
            const made = repository.make({ id: { n: 12345678901234567000 }, body: "made" });

            repository.stage(made);
            await unitOfWork.engine.commit();

            const stored = repository.persisted(made);

            stored.body = "made edit";
            repository.stage(stored);
            await unitOfWork.engine.commit();
        });

        expect(await selectNumberRows()).toEqual([
            { key: '{"n": 12345678901234567000}', body: "made edit" },
            { key: '{"n": 12345678901234567890}', body: "precise" },
        ]);
    });
});

// A date decodes to a LocalDate and an enum to its label, each naming
// exactly the value the server stores, so both are keys the ORM tracks
// and writes by.
describe("date and enum keys against voltis_test", () => {
    liveTest("each stored date is a key of its own: found, written and removed alone, and an inserted date matched to its row", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new DailyNoteRepository();

        await harness.adminExecuteRaw("insert into daily_notes (day, body) values ('2026-01-01', 'new year'), ('2026-01-02', 'next day'), ('2024-02-29', 'leap day')");

        await unitOfWork.inRequest(async () =>
        {
            const notes = await repository.query().orderBy(dailyNotes.day.asc()).get();

            expect(new Set(notes).size).toBe(3);
            expect(await repository.findOrFail(LocalDate.of(2026, 1, 2))).toBe(notes[2] as MutableRow<typeof dailyNotes>);
            expect(await repository.findOrFail(LocalDate.of(2024, 2, 29))).toBe(notes[0] as MutableRow<typeof dailyNotes>);

            const nextDay = notes[2] as MutableRow<typeof dailyNotes>;

            nextDay.body = "next day edit";
            repository.stage(nextDay);
            repository.remove(notes[0] as MutableRow<typeof dailyNotes>);
            repository.stage(repository.make({ day: LocalDate.of(2026, 12, 31), body: "new year's eve" }));
            await unitOfWork.engine.commit();

            const eve = await repository.findOrFail(LocalDate.of(2026, 12, 31));

            eve.body = "new year's eve edit";
            repository.stage(eve);
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select day::text as day, body from daily_notes order by day")).rows).toEqual([
            { day: "2026-01-01", body: "new year" },
            { day: "2026-01-02", body: "next day edit" },
            { day: "2026-12-31", body: "new year's eve edit" },
        ]);
    });

    liveTest("a date inside a composite key keeps each row apart", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new SensorDayRepository();

        await harness.adminExecuteRaw("insert into sensor_days (sensor_id, day, reading) values (7, '2026-01-01', 'a'), (7, '2026-01-02', 'b'), (8, '2026-01-01', 'c')");

        await unitOfWork.inRequest(async () =>
        {
            const reading = await repository.findOrFail({ sensorId: 7, day: LocalDate.of(2026, 1, 2) });

            expect(reading.reading).toBe("b");
            expect(await repository.findMany([{ sensorId: 7, day: LocalDate.of(2026, 1, 1) }, { sensorId: 8, day: LocalDate.of(2026, 1, 1) }])).toHaveLength(2);

            reading.reading = "b edit";
            repository.stage(reading);
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select sensor_id, day::text as day, reading from sensor_days order by sensor_id, day")).rows).toEqual([
            { sensor_id: 7, day: "2026-01-01", reading: "a" },
            { sensor_id: 7, day: "2026-01-02", reading: "b edit" },
            { sensor_id: 8, day: "2026-01-01", reading: "c" },
        ]);
    });

    liveTest("relations attach by a date key, from a read and from held objects", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new DailyNoteRepository();
        const entryRepository = new DayEntryRepository();

        await harness.adminExecuteRaw(`
            insert into daily_notes (day, body) values ('2026-01-01', 'new year'), ('2026-01-02', 'next day');
            insert into day_entries (id, day, body) values (1, '2026-01-01', 'first'), (2, '2026-01-02', 'second'), (3, '2026-01-02', 'third');
        `);

        await unitOfWork.inRequest(async () =>
        {
            const notes = await repository.query().with(repository.relations.entries).orderBy(dailyNotes.day.asc()).get();

            expect(notes.map((note) => note.entries.map((entry) => entry.body))).toEqual([["first"], ["second", "third"]]);

            const entries = await entryRepository.query().orderBy(dayEntries.id.asc()).get();

            await entryRepository.load(entries, entryRepository.relations.note);
            expect(entries.map((entry) => Reflect.get(entry, "note"))).toEqual([notes[0], notes[1], notes[1]]);
        });
    });

    liveTest("each enum label is a key of its own, case included: found, written and removed alone, and an inserted label matched to its row", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new StatusNoteRepository();

        await harness.adminExecuteRaw("insert into status_notes (status, body) values ('active', 'lower'), ('Active', 'capital')");

        await unitOfWork.inRequest(async () =>
        {
            const lower = await repository.findOrFail("active");
            const capital = await repository.findOrFail("Active");

            expect([lower.body, capital.body]).toEqual(["lower", "capital"]);
            expect(await repository.findOrFail("Active")).toBe(capital);

            capital.body = "capital edit";
            repository.stage(capital);
            repository.remove(lower);
            repository.stage(repository.make({ status: "archived", body: "archived" }));
            await unitOfWork.engine.commit();

            const archived = await repository.findOrFail("archived");

            archived.body = "archived edit";
            repository.stage(archived);
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select status::text as status, body from status_notes order by body")).rows).toEqual([
            { status: "archived", body: "archived edit" },
            { status: "Active", body: "capital edit" },
        ]);
    });
});

