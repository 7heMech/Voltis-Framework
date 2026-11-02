import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { ImmutableColumnChangedError } from "@voltis/modules/Database/Errors/ImmutableColumnChangedError";
import { belongsTo } from "@voltis/modules/Database/Orm/Helpers/belongsTo";
import { belongsToMany } from "@voltis/modules/Database/Orm/Helpers/belongsToMany";
import { hasMany } from "@voltis/modules/Database/Orm/Helpers/hasMany";
import { relations } from "@voltis/modules/Database/Orm/Helpers/relations";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveUnitOfWork } from "@voltis/modules/Testing/Internal/Database/LiveUnitOfWork";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { MutableRow } from "@voltis/modules/Database/Orm/Types/MutableRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "array_keys" });

const records = table("records", { id: text().array().primaryKey(), body: text() });
const softRecords = table("soft_records", { id: text().array().primaryKey(), body: text(), ...softDeletes() }, { softDeletes: true });
const compositeRecords = table("composite_records", { tenant: text(), id: text().array(), body: text() }, { primaryKey: ["tenant", "id"] });
const integerRecords = table("integer_records", { id: bigint().array().primaryKey(), body: text() });
const uuidRecords = table("uuid_records", { id: uuid().array().primaryKey(), body: text() });
const documentRecords = table("document_records", { id: jsonb<DatabaseValue>().array().primaryKey(), body: text() });
const numberDocumentRecords = table("number_document_records", { id: jsonb<{ readonly n: number }>().array().primaryKey(), body: text() });
const children = table("children", {
    id: integer().primaryKey(),
    ownerId: text().array().references((): ReferencedColumn => records.id),
    body: text(),
});
const groups = table("groups", { id: text().array().primaryKey(), body: text() });
const memberships = table("memberships", {
    id: integer().primaryKey(),
    ownerId: text().array().references((): ReferencedColumn => records.id),
    groupId: text().array().references((): ReferencedColumn => groups.id),
});

class ArrayRepository extends TableRepository<typeof records>
{
    protected readonly table = records;
    public readonly relations = relations(records, {
        children: hasMany(children, children.ownerId),
        groups: belongsToMany(groups, memberships),
    });
}

class CompositeRepository extends TableRepository<typeof compositeRecords>
{
    protected readonly table = compositeRecords;
}

class SoftArrayRepository extends TableRepository<typeof softRecords>
{
    protected readonly table = softRecords;
}

class IntegerArrayRepository extends TableRepository<typeof integerRecords>
{
    protected readonly table = integerRecords;
}

class UuidArrayRepository extends TableRepository<typeof uuidRecords>
{
    protected readonly table = uuidRecords;
}

class DocumentArrayRepository extends TableRepository<typeof documentRecords>
{
    protected readonly table = documentRecords;
}

class NumberDocumentArrayRepository extends TableRepository<typeof numberDocumentRecords>
{
    protected readonly table = numberDocumentRecords;
}

class ChildRepository extends TableRepository<typeof children>
{
    protected readonly table = children;
    public readonly relations = relations(children, { owner: belongsTo(records, children.ownerId) });
}

const boundUnitsOfWork: LiveUnitOfWork[] = [];

function bindUnitOfWork(): LiveUnitOfWork
{
    const unitOfWork = LiveUnitOfWork.bind(harness, { applicationName: "voltis-live-array-keys", withEncryption: false });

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
        create table records (id text[] primary key, body text not null);
        create table soft_records (id text[] primary key, body text not null, deleted_at timestamptz(3));
        create table composite_records (tenant text not null, id text[] not null, body text not null, primary key (tenant, id));
        create table integer_records (id bigint[] primary key, body text not null);
        create table uuid_records (id uuid[] primary key, body text not null);
        create table document_records (id jsonb[] primary key, body text not null);
        create table number_document_records (id jsonb[] primary key, body text not null);
        create table children (id integer primary key, owner_id text[] not null references records (id), body text not null);
        create table groups (id text[] primary key, body text not null);
        create table memberships (
            id integer primary key,
            owner_id text[] not null references records (id),
            group_id text[] not null references groups (id)
        );
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw("truncate memberships, children, groups, records, soft_records, composite_records, integer_records, uuid_records, document_records, number_document_records");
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

describe("array keys against voltis_test", () => {
    liveTest.each([
        ["commas", ["a,b", "c"], ["a", "b,c"]],
        ["empty arrays", [], [""]],
        ["NULL elements", [null], [""]],
        ["NULL text", [null], ["null"]],
        ["nested arrays", [["a", "b"]], ["a", "b"]],
    ] as const)("%s cannot make a public lookup return a held private row", async (_reason, privateKey, publicKey) => {
        const unitOfWork = bindUnitOfWork();
        const repository = new ArrayRepository();

        await harness.adminExecute("insert into records (id, body) values ($1, 'private'), ($2, 'public')", [privateKey, publicKey]);

        await unitOfWork.inRequest(async () =>
        {
            // NULL elements and multidimensional values exercise the
            // runtime boundary beyond the one-dimensional declaration.
            const privateRow = await repository.findOrFail(privateKey as never);
            const publicRow = await repository.findOrFail(publicKey as never);

            expect(privateRow.body).toBe("private");
            expect(publicRow.body).toBe("public");
            expect(publicRow).not.toBe(privateRow);
            expect(await repository.findOrFail(publicKey as never)).toBe(publicRow);

            const batch = await repository.findMany([privateKey, publicKey] as never);

            expect(batch).toHaveLength(2);
            expect(batch).toContain(privateRow);
            expect(batch).toContain(publicRow);

            publicRow.body = "public edit";
            repository.stage(publicRow);
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select body from records order by body")).rows).toEqual([{ body: "private" }, { body: "public edit" }]);
    });

    liveTest("distinct keys insert together, match RETURNING, update independently and delete in one batch", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new ArrayRepository();

        await unitOfWork.inRequest(async () =>
        {
            const privateRow = repository.make({ id: ["a,b", "c"], body: "private" });
            const publicRow = repository.make({ id: ["a", "b,c"], body: "public" });

            repository.stage(privateRow);
            repository.stage(publicRow);
            await unitOfWork.engine.commit();
            expect(await repository.findOrFail(["a,b", "c"])).toBe(privateRow);
            expect(await repository.findOrFail(["a", "b,c"])).toBe(publicRow);

            privateRow.body = "private edit";
            publicRow.body = "public edit";
            repository.stage(privateRow);
            repository.stage(publicRow);
            await unitOfWork.engine.commit();
            expect((await harness.adminExecute("select body from records order by body")).rows).toEqual([{ body: "private edit" }, { body: "public edit" }]);

            repository.remove(privateRow);
            repository.remove(publicRow);
            await unitOfWork.engine.commit();
            expect(unitOfWork.engine.isTracked(privateRow)).toBe(false);
            expect(unitOfWork.engine.isTracked(publicRow)).toBe(false);
        });

        expect((await harness.adminExecute("select body from records")).rows).toEqual([]);
    });

    liveTest("whole-array membership and exclusion compare candidates of different lengths, including NULL elements", async () => {
        const unitOfWork = bindUnitOfWork();

        await harness.adminExecuteRaw(`insert into records (id, body) values
            (array['a,b','c'], 'private'), (array['a','b,c'], 'public'),
            (array[]::text[], 'empty'), (array[null]::text[], 'null element')`);

        const candidates = [["a", "b,c"], [], [null]];
        const included = await unitOfWork.connection().from(records)
            .where(records.id.in(candidates as never)).orderBy(records.body.asc()).get();
        const excluded = await unitOfWork.connection().from(records)
            .where(records.id.notIn(candidates as never)).get();

        expect(included.map((row) => row.body)).toEqual(["empty", "null element", "public"]);
        expect(excluded.map((row) => row.body)).toEqual(["private"]);
        expect(await unitOfWork.connection().from(records).where(records.id.in([])).get()).toEqual([]);
        expect(await unitOfWork.connection().from(records).where(records.id.notIn([])).count()).toBe(4);
    });

    liveTest("array cells inside a composite key remain separate for lookups and writes", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new CompositeRepository();

        await unitOfWork.inRequest(async () =>
        {
            const privateRow = repository.make({ tenant: "one", id: ["a,b", "c"], body: "private" });
            const publicRow = repository.make({ tenant: "one", id: ["a", "b,c"], body: "public" });

            repository.stage(privateRow);
            repository.stage(publicRow);
            await unitOfWork.engine.commit();
            expect(await repository.findOrFail({ tenant: "one", id: ["a,b", "c"] })).toBe(privateRow);
            expect(await repository.findOrFail({ tenant: "one", id: ["a", "b,c"] })).toBe(publicRow);
            expect(await repository.findMany([{ tenant: "one", id: ["a,b", "c"] }, { tenant: "one", id: ["a", "b,c"] }])).toHaveLength(2);
        });
    });

    liveTest("integer and UUID array inserts match the stored spelling returned by PostgreSQL", async () => {
        const unitOfWork = bindUnitOfWork();
        const integerRepository = new IntegerArrayRepository();
        const uuidRepository = new UuidArrayRepository();

        await unitOfWork.inRequest(async () =>
        {
            const integerRow = integerRepository.make({ id: ["+005", "9007199254740993"], body: "integer" });
            const uuidRow = uuidRepository.make({ id: ["A0EEBC999C0B4EF8BB6D6BB9BD380A11"], body: "uuid" });

            integerRepository.stage(integerRow);
            uuidRepository.stage(uuidRow);
            await unitOfWork.engine.commit();
            expect(integerRow.id).toEqual(["5", "9007199254740993"]);
            expect(uuidRow.id).toEqual(["a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"]);
            expect(await integerRepository.findOrFail(["5", "9007199254740993"])).toBe(integerRow);
            expect(await uuidRepository.findOrFail(["a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"])).toBe(uuidRow);
        });
    });

    liveTest("JSON array keys distinguish numbers, strings and documents with different values", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new DocumentArrayRepository();

        // Quoted JSON strings must reach the server as JSON, rather
        // than being interpreted by pg as numeric JSON input.
        await harness.adminExecuteRaw(`insert into document_records (id, body) values
            (array['1'::jsonb], 'number'), (array['"1"'::jsonb], 'string'),
            (array['{"role":"private"}'::jsonb], 'private'), (array['{"role":"public"}'::jsonb], 'public')`);

        await unitOfWork.inRequest(async () =>
        {
            const rows = await repository.all();

            expect(rows).toHaveLength(4);
            expect(new Set(rows).size).toBe(4);
            expect(rows.map((row) => row.body).sort()).toEqual(["number", "private", "public", "string"]);
        });
    });

    liveTest("belongsTo, hasMany and pivot loading attach each row to its actual array key", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new ArrayRepository();
        const childRepository = new ChildRepository();

        await harness.adminExecuteRaw(`
            insert into records (id, body) values (array['a,b','c'], 'private'), (array['a','b,c'], 'public');
            insert into children (id, owner_id, body) values (1, array['a,b','c'], 'private child'), (2, array['a','b,c'], 'public child');
            insert into groups (id, body) values (array['x,y','z'], 'private group'), (array['x','y,z'], 'public group');
            insert into memberships (id, owner_id, group_id) values
                (1, array['a,b','c'], array['x,y','z']), (2, array['a','b,c'], array['x','y,z']);
        `);

        await unitOfWork.inRequest(async () =>
        {
            const owners = await repository.query().with(repository.relations.children, repository.relations.groups).orderBy(records.body.asc()).get();

            expect(owners.map((owner) => ({ body: owner.body, children: owner.children.map((child) => child.body), groups: owner.groups.map((group) => group.body) })))
                .toEqual([
                    { body: "private", children: ["private child"], groups: ["private group"] },
                    { body: "public", children: ["public child"], groups: ["public group"] },
                ]);

            const loadedChildren = await childRepository.query().with(childRepository.relations.owner).orderBy(children.id.asc()).get();

            expect(loadedChildren.map((child) => child.owner.body)).toEqual(["private", "public"]);
            expect(loadedChildren[0]?.owner).toBe(owners[0]);
            expect(loadedChildren[1]?.owner).toBe(owners[1]);
        });
    });
});

// Key arrays are readonly in TypeScript; reflection exercises edits from untyped callers.
describe("mutable array keys never redirect a write against voltis_test", () => {
    liveTest.each(["lookup", "relation", "insert", "firstOrCreate", "updateOrCreate"] as const)("a row tracked through %s keeps its original key after an in-place edit", async (source) => {
        const unitOfWork = bindUnitOfWork();
        const repository = new ArrayRepository();

        await harness.adminExecuteRaw("insert into records (id, body) values (array['victim'], 'victim original')");

        if (source !== "insert")
        {
            await harness.adminExecuteRaw("insert into records (id, body) values (array['owner'], 'owner original')");
        }

        await unitOfWork.inRequest(async () =>
        {
            let owner: MutableRow<typeof records>;

            if (source === "relation")
            {
                await harness.adminExecuteRaw("insert into children (id, owner_id, body) values (1, array['owner'], 'child')");

                const childRepository = new ChildRepository();
                const child = await childRepository.with(childRepository.relations.owner).findOrFail(1);

                owner = child.owner;
            }
            else if (source === "insert")
            {
                const made = repository.make({ id: ["owner"], body: "owner original" });

                repository.stage(made);
                await unitOfWork.engine.commit();
                owner = repository.persisted(made);
            }
            else if (source === "firstOrCreate")
            {
                owner = await repository.firstOrCreate({ id: ["owner"] }, { body: "owner original" });
            }
            else if (source === "updateOrCreate")
            {
                owner = await repository.updateOrCreate({ id: ["owner"] }, { body: "owner refreshed" });
            }
            else
            {
                owner = await repository.findOrFail(["owner"]);
            }

            Reflect.set(owner.id, "0", "victim");
            owner.body = "owner edited";
            repository.stage(owner);

            const refusal = await FailureCapture.rejection(async () => await unitOfWork.engine.commit(), ImmutableColumnChangedError);

            expect([refusal.tableName, refusal.columnName, refusal.columnKind]).toEqual(["records", "id", "primary-key"]);
            expect((await harness.adminExecute("select body from records where id = array['victim']")).rows).toEqual([{ body: "victim original" }]);

            // Restoring the original key permits a real edit: mutable
            // key types remain supported, with the recorded identity fixed.
            Reflect.set(owner.id, "0", "owner");
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select id[1] as name, body from records order by name")).rows).toEqual([
            { name: "owner", body: "owner edited" },
            { name: "victim", body: "victim original" },
        ]);
    });

    liveTest("bulk removals use the original array keys even after both rows' keys are edited in place", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new ArrayRepository();

        await harness.adminExecuteRaw(`insert into records (id, body) values
            (array['owner one'], 'owner one'), (array['owner two'], 'owner two'),
            (array['victim one'], 'victim one'), (array['victim two'], 'victim two')`);

        await unitOfWork.inRequest(async () =>
        {
            const owners = await repository.findMany([["owner one"], ["owner two"]]);

            expect(owners).toHaveLength(2);

            for (const owner of owners)
            {
                Reflect.set(owner.id, "0", owner.body.replace("owner", "victim"));
                repository.remove(owner);
            }

            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select body from records order by body")).rows).toEqual([{ body: "victim one" }, { body: "victim two" }]);
    });

    liveTest("an edited array inside a composite key cannot redirect an UPDATE or DELETE", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new CompositeRepository();

        await harness.adminExecuteRaw(`insert into composite_records (tenant, id, body) values
            ('one', array['owner'], 'owner original'), ('one', array['victim'], 'victim original')`);

        await unitOfWork.inRequest(async () =>
        {
            const owner = await repository.findOrFail({ tenant: "one", id: ["owner"] });

            Reflect.set(owner.id, "0", "victim");
            owner.body = "owner edited";
            repository.stage(owner);
            await FailureCapture.rejection(async () => await unitOfWork.engine.commit(), ImmutableColumnChangedError);
            unitOfWork.engine.discard();
            repository.remove(owner);
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select body from composite_records")).rows).toEqual([{ body: "victim original" }]);
    });

    liveTest("a soft removal retires the originally loaded row after an in-place key edit", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new SoftArrayRepository();

        await harness.adminExecuteRaw(`insert into soft_records (id, body) values
            (array['owner'], 'owner original'), (array['victim'], 'victim original')`);

        await unitOfWork.inRequest(async () =>
        {
            const owner = await repository.findOrFail(["owner"]);

            Reflect.set(owner.id, "0", "victim");
            repository.remove(owner);
            await unitOfWork.engine.commit();
            Reflect.set(owner.id, "0", "owner");
        });

        expect((await harness.adminExecute("select id[1] as name, deleted_at is not null as retired from soft_records order by name")).rows).toEqual([
            { name: "owner", retired: true }, { name: "victim", retired: false },
        ]);
    });

    liveTest("rolling back an upsert restores a record whose original key is still independent", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new ArrayRepository();

        await harness.adminExecuteRaw(`insert into records (id, body) values
            (array['owner'], 'owner original'), (array['victim'], 'victim original')`);

        await unitOfWork.inRequest(async () =>
        {
            const owner = await repository.findOrFail(["owner"]);
            const rollback = new Error("roll back the temporary upsert");
            const caught = await FailureCapture.rejection(async () => await unitOfWork.engine.transactional(async () =>
            {
                expect(await repository.updateOrCreate({ id: ["owner"] }, { body: "temporary" })).toBe(owner);
                throw rollback;
            }), Error);

            expect(caught).toBe(rollback);
            expect(owner.body).toBe("owner original");

            Reflect.set(owner.id, "0", "victim");
            owner.body = "owner edited";
            repository.stage(owner);
            await FailureCapture.rejection(async () => await unitOfWork.engine.commit(), ImmutableColumnChangedError);
            unitOfWork.engine.discard();
            Reflect.set(owner.id, "0", "owner");
            owner.body = "owner original";
        });

        expect((await harness.adminExecute("select id[1] as name, body from records order by name")).rows).toEqual([
            { name: "owner", body: "owner original" }, { name: "victim", body: "victim original" },
        ]);
    });
});

// PostgreSQL compares an array's bounds as well as its elements, so
// '[0:0]={owner}' and '{owner}' are two keys, though both decode to
// ['owner']. Prepending an element (`'owner' || array[...]`) is one
// everyday way to store a lower bound other than 1.
describe("array keys with explicit bounds against voltis_test", () => {
    liveTest("a row stored with explicit bounds is a key of its own for reads, lookups and writes", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new ArrayRepository();

        await harness.adminExecuteRaw("insert into records (id, body) values ('[0:0]={owner}', 'bounded'), (array['owner'], 'plain')");

        await unitOfWork.inRequest(async () =>
        {
            const [bounded, plain] = await repository.query().orderBy(records.body.asc()).get();

            expect([bounded?.body, plain?.body]).toEqual(["bounded", "plain"]);
            expect(plain).not.toBe(bounded);
            expect(bounded?.id).toEqual(["owner"]);
            expect(await repository.findOrFail(["owner"])).toBe(plain as MutableRow<typeof records>);
            expect(await repository.findMany([["owner"]])).toEqual([plain as MutableRow<typeof records>]);

            (bounded as MutableRow<typeof records>).body = "bounded edit";
            repository.stage(bounded as MutableRow<typeof records>);
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select array_lower(id, 1) as lower, body from records order by body")).rows).toEqual([
            { lower: 0, body: "bounded edit" },
            { lower: 1, body: "plain" },
        ]);
    });

    liveTest("removing a bounded row deletes that row alone, and a soft removal retires it alone", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new ArrayRepository();
        const softRepository = new SoftArrayRepository();

        await harness.adminExecuteRaw(`
            insert into records (id, body) values ('[0:0]={owner}', 'bounded'), (array['owner'], 'plain');
            insert into soft_records (id, body) values ('[0:0]={owner}', 'bounded'), (array['owner'], 'plain');
        `);

        await unitOfWork.inRequest(async () =>
        {
            const bounded = await repository.query().where(records.body.eq("bounded")).firstOrFail();
            const softBounded = await softRepository.query().where(softRecords.body.eq("bounded")).firstOrFail();

            repository.remove(bounded);
            softRepository.remove(softBounded);
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select body from records")).rows).toEqual([{ body: "plain" }]);
        expect((await harness.adminExecute("select body, deleted_at is not null as retired from soft_records order by body")).rows).toEqual([
            { body: "bounded", retired: true },
            { body: "plain", retired: false },
        ]);
    });

    liveTest("multidimensional bounds and an array inside a composite key keep their rows apart", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new ArrayRepository();
        const compositeRepository = new CompositeRepository();

        await harness.adminExecuteRaw(`
            insert into records (id, body) values ('[0:0][1:2]={{a,b}}', 'bounded'), (array[array['a','b']], 'plain');
            insert into composite_records (tenant, id, body) values ('one', '[2:2]={owner}', 'bounded'), ('one', array['owner'], 'plain');
        `);

        await unitOfWork.inRequest(async () =>
        {
            const rows = await repository.query().orderBy(records.body.asc()).get();
            const compositeRows = await compositeRepository.query().orderBy(compositeRecords.body.asc()).get();

            expect(new Set(rows).size).toBe(2);
            expect(new Set(compositeRows).size).toBe(2);
            expect(await compositeRepository.findOrFail({ tenant: "one", id: ["owner"] })).toBe(compositeRows[1] as MutableRow<typeof compositeRecords>);

            for (const row of [...rows, ...compositeRows])
            {
                row.body = `${row.body} edit`;
            }

            repository.stage(rows[0] as MutableRow<typeof records>);
            compositeRepository.stage(compositeRows[0] as MutableRow<typeof compositeRecords>);
            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select array_dims(id) as dims, body from records order by body")).rows).toEqual([
            { dims: "[0:0][1:2]", body: "bounded edit" },
            { dims: "[1:1][1:2]", body: "plain" },
        ]);
        expect((await harness.adminExecute("select array_dims(id) as dims, body from composite_records order by body")).rows).toEqual([
            { dims: "[2:2]", body: "bounded edit" },
            { dims: "[1:1]", body: "plain" },
        ]);
    });

    liveTest("relation loads attach each row by its bounded key, from a read and from held objects", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new ArrayRepository();
        const childRepository = new ChildRepository();

        await harness.adminExecuteRaw(`
            insert into records (id, body) values ('[0:0]={owner}', 'bounded'), (array['owner'], 'plain');
            insert into children (id, owner_id, body) values (1, '[0:0]={owner}', 'bounded child'), (2, array['owner'], 'plain child');
            insert into groups (id, body) values ('[0:0]={group}', 'bounded group'), (array['group'], 'plain group');
            insert into memberships (id, owner_id, group_id) values (1, '[0:0]={owner}', '[0:0]={group}'), (2, array['owner'], array['group']);
        `);

        await unitOfWork.inRequest(async () =>
        {
            const ownersOf = (owners: readonly MutableRow<typeof records>[]): unknown => owners.map((owner) => ({
                body: owner.body,
                children: Reflect.get(owner, "children").map((child: MutableRow<typeof children>) => child.body),
                groups: Reflect.get(owner, "groups").map((group: MutableRow<typeof groups>) => group.body),
            }));
            const expectedOwners = [
                { body: "bounded", children: ["bounded child"], groups: ["bounded group"] },
                { body: "plain", children: ["plain child"], groups: ["plain group"] },
            ];

            const owners = await repository.query().with(repository.relations.children, repository.relations.groups).orderBy(records.body.asc()).get();

            expect(ownersOf(owners)).toEqual(expectedOwners);

            // Held objects are read as they hold them: the bounds come
            // from what the unit of work recorded when it loaded them.
            await repository.load(owners, repository.relations.children, repository.relations.groups);
            expect(ownersOf(owners)).toEqual(expectedOwners);

            const loadedChildren = await childRepository.query().with(childRepository.relations.owner).orderBy(children.id.asc()).get();

            expect(loadedChildren.map((child) => child.owner.body)).toEqual(["bounded", "plain"]);
            expect(loadedChildren[0]?.owner).toBe(owners[0]);

            await childRepository.load(loadedChildren, childRepository.relations.owner);
            expect(loadedChildren.map((child) => child.owner.body)).toEqual(["bounded", "plain"]);
        });
    });

    liveTest("a held bounded row stays a key of its own after a commit writes it", async () => {
        const unitOfWork = bindUnitOfWork();
        const childRepository = new ChildRepository();

        await harness.adminExecuteRaw(`
            insert into records (id, body) values ('[0:0]={owner}', 'bounded'), (array['owner'], 'plain');
            insert into children (id, owner_id, body) values (1, '[0:0]={owner}', 'bounded child');
        `);

        await unitOfWork.inRequest(async () =>
        {
            const child = await childRepository.with(childRepository.relations.owner).findOrFail(1);

            expect(child.owner.body).toBe("bounded");

            // The UPDATE leaves the foreign key unwritten, so the row
            // still stores its bounds, and a later load finds its owner.
            child.body = "bounded child edit";
            childRepository.stage(child);
            await unitOfWork.engine.commit();
            await childRepository.load([child], childRepository.relations.owner);

            expect(child.owner.body).toBe("bounded");
        });
    });
});

describe("jsonb[] keys holding numbers a JavaScript number cannot hold exactly against voltis_test", () => {
    liveTest("a row keyed by a number past a double's precision is a key of its own, written alone", async () => {
        const unitOfWork = bindUnitOfWork();
        const repository = new NumberDocumentArrayRepository();

        await harness.adminExecuteRaw(`insert into number_document_records (id, body) values
            (array['{"n": 12345678901234567890}'::jsonb], 'precise'), (array['{"n": 12345678901234567000}'::jsonb], 'rounded')`);

        await unitOfWork.inRequest(async () =>
        {
            const rows = await repository.query().orderBy(numberDocumentRecords.body.asc()).get();

            expect(new Set(rows).size).toBe(2);

            for (const row of rows.filter((loadedRow) => loadedRow.body === "precise"))
            {
                row.body = "precise edit";
                repository.stage(row);
            }

            await unitOfWork.engine.commit();
        });

        expect((await harness.adminExecute("select body from number_document_records order by body")).rows).toEqual([{ body: "precise edit" }, { body: "rounded" }]);
    });
});

