import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { ImmutableColumnChangedError } from "@voltis/modules/Database/Errors/ImmutableColumnChangedError";
import { belongsTo } from "@voltis/modules/Database/Orm/Helpers/belongsTo";
import { belongsToMany } from "@voltis/modules/Database/Orm/Helpers/belongsToMany";
import { hasMany } from "@voltis/modules/Database/Orm/Helpers/hasMany";
import { hasOne } from "@voltis/modules/Database/Orm/Helpers/hasOne";
import { relations } from "@voltis/modules/Database/Orm/Helpers/relations";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { bytea } from "@voltis/modules/Database/Schema/Helpers/bytea";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveUnitOfWork } from "@voltis/modules/Testing/Internal/Database/LiveUnitOfWork";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

type JsonKey = string | number | boolean;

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

    await harness.adminExecuteRaw("truncate memberships, children, groups, records, binary_records, composite_records");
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
