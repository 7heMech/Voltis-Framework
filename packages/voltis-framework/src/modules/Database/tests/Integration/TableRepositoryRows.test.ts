import { afterEach, describe, expect, test } from "bun:test";

import { RequestOwnedObjectError } from "@voltis/modules/Database/Errors/RequestOwnedObjectError";
import { RowNotPersistedError } from "@voltis/modules/Database/Errors/RowNotPersistedError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { db } from "@voltis/modules/Database/Helpers/db";
import { belongsTo } from "@voltis/modules/Database/Orm/Helpers/belongsTo";
import { relations } from "@voltis/modules/Database/Orm/Helpers/relations";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { uuidv7 } from "@voltis/modules/Database/Query/Helpers/uuidv7";
import { alias } from "@voltis/modules/Database/Schema/Helpers/alias";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import { uuidPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/uuidPrimaryKey";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Identity } from "@voltis/modules/Domain/Identity";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * A table repository's new rows and its typing of stored ones. `make()`
 * builds a new row from the values given, sending nothing, and gives a
 * row of a table keyed by one uuid column with a default — flagged with
 * `.primaryKey()` or named by the table's `primaryKey` option — its key
 * in the app, a UUIDv7, so the row has its key before it is committed;
 * every other key, a composite one included, is left to the caller or
 * the database. A row belongs to the table it was made for, or loaded
 * from: a repository of another table refuses it, at staging and at
 * `persisted()`, naming both tables. `persisted()` hands a row back
 * typed in full only once the unit of work holds a record of it as a
 * row of the repository's table, since only then are its stored
 * columns known.
 */

const members = table("members", { id: uuidPrimaryKey(), email: text() });
const tokens = table("tokens", { id: uuid().primaryKey(), label: text() });
const orders = table("orders", { id: idPrimaryKey(), reference: text() });
const tallies = table("tallies", { id: serial().primaryKey(), label: text() });
const memberships = table(
    "memberships",
    { teamId: integer(), userId: integer(), role: text() },
    { primaryKey: ["teamId", "userId"] }
);
const badges = table("badges", { id: uuid().default(uuidv7()), label: text() }, { primaryKey: ["id"] });
const pairs = table("pairs", { left: uuid().default(uuidv7()).primaryKey(), right: uuid().default(uuidv7()).primaryKey(), label: text() });
const links = table(
    "links",
    { left: uuid().default(uuidv7()), right: uuid().default(uuidv7()), label: text() },
    { primaryKey: ["left", "right"] }
);
const invites = table("invites", { id: uuidPrimaryKey(), token: uuid().default(uuidv7()), email: text() });

class MemberRepository extends TableRepository<typeof members>
{
    protected readonly table = members;
}

class TokenRepository extends TableRepository<typeof tokens>
{
    protected readonly table = tokens;
}

class OrderRepository extends TableRepository<typeof orders>
{
    protected readonly table = orders;
}

class TallyRepository extends TableRepository<typeof tallies>
{
    protected readonly table = tallies;
}

class MembershipRepository extends TableRepository<typeof memberships>
{
    protected readonly table = memberships;
}

class BadgeRepository extends TableRepository<typeof badges>
{
    protected readonly table = badges;
}

class PairRepository extends TableRepository<typeof pairs>
{
    protected readonly table = pairs;
}

class LinkRepository extends TableRepository<typeof links>
{
    protected readonly table = links;
}

class InviteRepository extends TableRepository<typeof invites>
{
    protected readonly table = invites;
}

// Two tables whose rows share a nullable column, so a row made for one
// is typed as a row the other can stage, as an app's tables often are.
const writers = table("writers", {
    id: idPrimaryKey(),
    name: text().nullable(),
    note: text().nullable(),
    ...softDeletes(),
}, { softDeletes: true });
const essays = table("essays", {
    id: idPrimaryKey(),
    title: text().nullable(),
    note: text().nullable(),
    writerId: foreignId((): ReferencedColumn => writers.id).nullable(),
    ...softDeletes(),
}, { softDeletes: true });

class WriterRepository extends TableRepository<typeof writers>
{
    protected readonly table = writers;
}

class EssayRepository extends TableRepository<typeof essays>
{
    protected readonly table = essays;

    public readonly relations = relations(essays, { writer: belongsTo(writers, essays.writerId) });
}

/** A second table repository over `essays`: a row of the table belongs to every repository of it. */
class EssayArchiveRepository extends TableRepository<typeof essays>
{
    protected readonly table = essays;
}

// The same declaration under another alias, and a table of the same
// name in another schema: the unit of work tells tables apart by their
// declaration, so the first is `essays` and the second is not.
const aliasedEssays = alias(essays, "filed_essays");
const essaysInArchiveSchema = table("essays", {
    id: idPrimaryKey(),
    title: text().nullable(),
    note: text().nullable(),
    writerId: integer().nullable(),
    ...softDeletes(),
}, { schema: "archive", softDeletes: true });

// A second declaration of the same SQL table: another table to the unit of work.
const essaysDeclaredAgain = table("essays", {
    id: idPrimaryKey(),
    title: text().nullable(),
    note: text().nullable(),
    writerId: integer().nullable(),
});

class RedeclaredEssayRepository extends TableRepository<typeof essaysDeclaredAgain>
{
    protected readonly table = essaysDeclaredAgain;
}

class AliasedEssayRepository extends TableRepository<typeof aliasedEssays>
{
    protected readonly table = aliasedEssays;
}

class ArchiveSchemaEssayRepository extends TableRepository<typeof essaysInArchiveSchema>
{
    protected readonly table = essaysInArchiveSchema;
}

class Writer extends AggregateRoot<number>
{
    private readonly name: string;

    private constructor(identity: Identity<number>, name: string)
    {
        super(identity);
        this.name = name;
    }

    public static create(name: string): Writer
    {
        return new Writer(Identity.pending(), name);
    }

    public static reconstitute(id: number, name: string): Writer
    {
        return new Writer(Identity.of(id), name);
    }

    public getName(): string
    {
        return this.name;
    }
}

/** The aggregate over `writers`, which the writer rows' table repository also reads. */
class WriterAggregateRepository extends AggregateRepository<typeof writers, Writer>
{
    protected readonly table = writers;

    protected toDomain(row: InferRow<typeof writers>): Writer
    {
        return Writer.reconstitute(row.id, row.name ?? "");
    }

    protected toRow(writer: Writer): InferInsert<typeof writers>
    {
        return { name: writer.getName() };
    }
}

// A table whose rows hold a document typed with a column essays also
// declares, so a document read off one is typed as a row essays can
// stage, as a document and a table often share field names.
const sketches = table("sketches", {
    id: idPrimaryKey(),
    outline: jsonb<{ note: string | null }>().nullable(),
});

class SketchRepository extends TableRepository<typeof sketches>
{
    protected readonly table = sketches;
}

// A second table with essays' columns, its relation reading the same
// foreign key, so an essay row is typed as a row it can load onto.
const drafts = table("drafts", {
    id: idPrimaryKey(),
    title: text().nullable(),
    note: text().nullable(),
    writerId: foreignId((): ReferencedColumn => writers.id).nullable(),
    ...softDeletes(),
}, { softDeletes: true });

class DraftRepository extends TableRepository<typeof drafts>
{
    protected readonly table = drafts;

    public readonly relations = relations(drafts, { writer: belongsTo(writers, drafts.writerId) });
}

// A table whose integer key the application assigns, sharing a column
// with writers, so a writer row is typed as a row it can stage.
const notices = table("notices", { id: integer().primaryKey(), note: text().nullable() });

class NoticeRepository extends TableRepository<typeof notices>
{
    protected readonly table = notices;
}

type StagingVerb = "stage" | "remove" | "hardDelete" | "restore";

const STAGING_VERBS: readonly StagingVerb[] = ["stage", "remove", "hardDelete", "restore"];

/** A UUIDv7: the version nibble 7 and the RFC 9562 variant bits, in canonical lowercase form. */
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CANONICAL_UUID = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";

const boundDatabases: FakeOrmDatabase[] = [];

/**
 * A fresh fake per case, holding one order, one writer, one essay by
 * that writer and one sketch with an outline, so every statement a
 * case reads is its own.
 */
function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind()
        .hold("orders", [{ id: 1, reference: "R-1" }])
        .hold("writers", [{ id: 1, name: "Ada", note: null, deleted_at: null }])
        .hold("essays", [{ id: 1, title: "On engines", note: null, writer_id: 1, deleted_at: null }])
        .hold("sketches", [{ id: 1, outline: { note: "from the outline" } }]);

    boundDatabases.push(database);

    return database;
}

/** Calls a staging verb of a table repository or an aggregate repository with `persistedObject`, whatever its type. */
function callStagingVerb(repository: EssayRepository | WriterAggregateRepository, verb: StagingVerb, persistedObject: object): void
{
    // Deliberately adversarial for a typed caller: a row of another table,
    // or a row where an entity is asked, which only a cast reaches.
    (repository[verb] as (this: typeof repository, stagedObject: never) => void).call(repository, persistedObject as never);
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("make()", () => {
    test("a row of a table keyed by a defaulted uuid, its key left out, is given a UUIDv7 key in the app, a new one each time", () => {
        bindDatabase();
        const repository = new MemberRepository();

        const first = repository.make({ email: "first@example.test" });
        const second = repository.make({ email: "second@example.test" });

        expect(first.id).toMatch(UUID_V7);
        expect(second.id).toMatch(UUID_V7);
        expect(second.id).not.toBe(first.id);
    });

    test("a key left undefined is given one too, as a key left out is", () => {
        bindDatabase();

        // An app compiles without exactOptionalPropertyTypes, so it can
        // pass an undefined key, which the framework's own types refuse.
        const member = new MemberRepository().make({ id: undefined, email: "member@example.test" } as { email: string });

        expect(member.id).toMatch(UUID_V7);
    });

    test("a key the caller gives is kept as given", () => {
        bindDatabase();

        expect(new MemberRepository().make({ id: CANONICAL_UUID, email: "member@example.test" }).id).toBe(CANONICAL_UUID);
    });

    test("a row of a table whose key is one uuid column with a default, named by the primaryKey option, is given a UUIDv7 key in the app too", () => {
        bindDatabase();
        const repository = new BadgeRepository();

        const badge = repository.make({ label: "first" });

        expect(badge.id).toMatch(UUID_V7);
        expect(repository.make({ id: CANONICAL_UUID, label: "second" }).id).toBe(CANONICAL_UUID);
    });

    test.each<[string, () => Record<string, unknown>]>([
        ["flagged with .primaryKey() on each column", () => new PairRepository().make({ label: "first" })],
        ["named by the primaryKey option", () => new LinkRepository().make({ label: "first" })],
    ])("no key is made for a composite key of uuid columns with defaults %s, which the database fills on INSERT", (_description, makeRow) => {
        bindDatabase();

        const row = makeRow();

        expect(Object.hasOwn(row, "left")).toBe(false);
        expect(Object.hasOwn(row, "right")).toBe(false);
        expect(row["label"]).toBe("first");
    });

    test("only the key is made: a uuid column with a default outside the key is left to the database", () => {
        bindDatabase();

        const invite = new InviteRepository().make({ email: "invite@example.test" });

        expect(invite.id).toMatch(UUID_V7);
        expect(Object.hasOwn(invite, "token")).toBe(false);
    });

    test.each<[string, () => Record<string, unknown>]>([
        ["a uuid key with no default, which the caller must give", () => new TokenRepository().make({ label: "no key" } as never)],
        ["an identity key the database assigns on INSERT", () => new OrderRepository().make({ reference: "R-2" })],
        ["a serial key", () => new TallyRepository().make({ label: "first" })],
        ["a composite key", () => new MembershipRepository().make({ role: "owner" } as never)],
    ])("no key is made for %s", (_description, makeRow) => {
        bindDatabase();

        const row = makeRow();

        expect(Object.hasOwn(row, "id")).toBe(false);
        expect(Object.hasOwn(row, "teamId")).toBe(false);
    });

    test("the new row is a copy of the values given, so a later change to them leaves it as it was", () => {
        bindDatabase();
        const values = { reference: "R-2" };

        const order = new OrderRepository().make(values);

        values.reference = "changed after make()";

        expect(order).not.toBe(values);
        expect(order.reference).toBe("R-2");
    });

    test("make() sends nothing and records nothing: the row is written only once staged and committed, under the key make() gave it", async () => {
        const database = bindDatabase();
        const repository = new MemberRepository();

        await runInTestRequestScope(async () =>
        {
            const member = repository.make({ email: "member@example.test" });

            expect(database.statements()).toEqual([]);
            expect(() => repository.persisted(member)).toThrow(RowNotPersistedError);

            repository.stage(member);
            await database.engine.commit();

            const [inserted] = database.insertedRowsSoFar();

            expect(inserted?.tableName).toBe("members");
            expect(inserted?.cells.get("id")).toBe(member.id);
        });
    });
});

describe("a make() row belongs to the table it was made for", () => {
    test("Regression: a row made for one table and staged through another table's repository is refused before any SQL, so nothing is INSERTed into that table", async () => {
        const database = bindDatabase();
        const writerRepository = new WriterRepository();
        const essayRepository = new EssayRepository();

        const outcome = await runInTestRequestScope(async () =>
        {
            // Compiles with no cast: the row's type is the values given,
            // a column both tables declare.
            const madeWriter = writerRepository.make({ note: "made as a writer" });
            const refusal = FailureCapture.thrown(() => essayRepository.stage(madeWriter), UntrackedRowError);

            await database.engine.commit();

            return { refusal: refusal, writes: database.writeStatements() };
        });

        expect([outcome.refusal.reason, outcome.refusal.tableName, outcome.refusal.otherTableName, outcome.refusal.entityName])
            .toEqual(["other-table", "essays", "writers", null]);
        expect(outcome.refusal.message).toContain("The unit of work cannot take a row of table 'writers' through a repository of table 'essays'");
        expect(outcome.writes).toEqual([]);
    });

    test.each([...STAGING_VERBS])("%s() through a table repository of another table refuses it as other-table, naming both tables, and the next commit writes nothing", async (verb) => {
        const database = bindDatabase();
        const writerRepository = new WriterRepository();
        const essayRepository = new EssayRepository();

        const outcome = await runInTestRequestScope(async () =>
        {
            const madeWriter = writerRepository.make({ name: "Grace" });
            const refusal = FailureCapture.thrown(() => callStagingVerb(essayRepository, verb, madeWriter), UntrackedRowError);

            await database.engine.commit();

            return { refusal: refusal, statements: database.statements().length };
        });

        expect([outcome.refusal.reason, outcome.refusal.tableName, outcome.refusal.otherTableName]).toEqual(["other-table", "essays", "writers"]);
        expect(outcome.refusal.message).toContain("only through a repository of the table it belongs to");
        expect(outcome.statements).toBe(0);
    });

    test.each([...STAGING_VERBS])("%s() through an aggregate repository of another table refuses it as other-table at the call, before its mapping ever reads it", async (verb) => {
        const database = bindDatabase();
        const essayRepository = new EssayRepository();
        const writerAggregates = new WriterAggregateRepository();

        const outcome = await runInTestRequestScope(async () =>
        {
            const madeEssay = essayRepository.make({ title: "Made as an essay" });
            const refusal = FailureCapture.thrown(() => callStagingVerb(writerAggregates, verb, madeEssay), UntrackedRowError);

            await database.engine.commit();

            return { refusal: refusal, statements: database.statements().length };
        });

        expect([outcome.refusal.reason, outcome.refusal.tableName, outcome.refusal.otherTableName, outcome.refusal.entityName])
            .toEqual(["other-table", "writers", "essays", null]);
        expect(outcome.refusal.message).toContain("cannot take a row of table 'essays' through a repository of table 'writers'");
        expect(outcome.statements).toBe(0);
    });

    test("any table repository over the row's own table stages it, and the commit INSERTs it into that table", async () => {
        const database = bindDatabase();
        const essayRepository = new EssayRepository();
        const essayArchive = new EssayArchiveRepository();

        await runInTestRequestScope(async () =>
        {
            const madeEssay = essayRepository.make({ title: "Filed in the archive" });

            essayArchive.stage(madeEssay);
            await database.engine.commit();

            expect(essayArchive.persisted(madeEssay).id).toBe(101);
        });

        expect(database.insertedRowsSoFar().map((insertedRow) => insertedRow.tableName)).toEqual(["essays"]);
    });

    test("a repository over another alias of the row's table stages it, commits it and hands it back: an alias names the same table", async () => {
        const database = bindDatabase();
        const essayRepository = new EssayRepository();
        const filedEssays = new AliasedEssayRepository();

        await runInTestRequestScope(async () =>
        {
            const madeEssay = essayRepository.make({ title: "Filed under an alias" });
            const loadedEssay = await essayRepository.findOrFail(1);

            filedEssays.stage(madeEssay);
            await database.engine.commit();

            const committedEssay = filedEssays.persisted(madeEssay);

            expect(committedEssay).toBe(madeEssay as typeof committedEssay);
            expect(committedEssay.id).toBe(101);
            expect(filedEssays.persisted(loadedEssay)).toBe(loadedEssay);
        });

        expect(database.writeStatements()).toHaveLength(1);
        expect(database.writeStatements()[0]).toStartWith('insert into "essays"');
    });

    test("a second declaration of the same SQL table is another table, and the refusal says so rather than naming one table twice", async () => {
        bindDatabase();
        const essayRepository = new EssayRepository();
        const redeclaredEssays = new RedeclaredEssayRepository();

        const refusal = await runInTestRequestScope(() =>
            FailureCapture.thrown(() => redeclaredEssays.stage(essayRepository.make({ title: "Made for the first declaration" })), UntrackedRowError)
        );

        expect([refusal.reason, refusal.tableName, refusal.otherTableName]).toEqual(["other-table", "essays", "essays"]);
        expect(refusal.message).toContain("cannot take a row of table 'essays' through a repository of another declaration of table 'essays'");
    });

    test("a table of the same name in another schema is another table, and the refusal names it with its schema", async () => {
        bindDatabase();
        const essayRepository = new EssayRepository();
        const archivedEssays = new ArchiveSchemaEssayRepository();

        const refusal = await runInTestRequestScope(() =>
            FailureCapture.thrown(() => archivedEssays.stage(essayRepository.make({ title: "Not archived" })), UntrackedRowError)
        );

        expect([refusal.reason, refusal.tableName, refusal.otherTableName]).toEqual(["other-table", "archive.essays", "essays"]);
        expect(refusal.message).toContain("cannot take a row of table 'essays' through a repository of table 'archive.essays'");
    });

    test("unstage() takes the row out of the next commit through any repository, as it takes any staged object: it writes nothing, so it checks no table", async () => {
        const database = bindDatabase();
        const writerRepository = new WriterRepository();
        const essayRepository = new EssayRepository();

        await runInTestRequestScope(async () =>
        {
            const madeWriter = writerRepository.make({ note: "staged, then taken out" });

            writerRepository.stage(madeWriter);
            essayRepository.unstage(madeWriter);
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
    });

    test("another request's row of another table is refused for its request first, with RequestOwnedObjectError, never with a reason naming its table", async () => {
        bindDatabase();
        const writerRepository = new WriterRepository();
        const essayRepository = new EssayRepository();
        const madeElsewhere = await runInTestRequestScope(() => writerRepository.make({ note: "Made elsewhere" }));

        const refusals = await runInTestRequestScope(() => [
            FailureCapture.thrown(() => essayRepository.stage(madeElsewhere), RequestOwnedObjectError),
            FailureCapture.thrown(() => essayRepository.persisted(madeElsewhere), RequestOwnedObjectError),
        ]);

        expect(refusals.map((refusal) => refusal.reason)).toEqual(["other-request", "other-request"]);
    });
});

describe("persisted()", () => {
    test("a row the request loaded is handed back as the same object", async () => {
        bindDatabase();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(1);

            expect(repository.persisted(order)).toBe(order);
        });
    });

    test("a row made with make() is refused before the commit that inserts it, and handed back after it, keyed as the INSERT returned", async () => {
        const database = bindDatabase();
        const repository = new OrderRepository();

        await runInTestRequestScope(async () =>
        {
            const order = repository.make({ reference: "R-2" });

            FailureCapture.thrown(() => repository.persisted(order), RowNotPersistedError);

            repository.stage(order);
            await database.engine.commit();

            const stored = repository.persisted(order);

            expect(stored).toBe(order as typeof stored);
            expect(stored.id).toBe(101);
        });
    });

    test.each<[string, (repository: OrderRepository) => Promise<object>]>([
        ["read with the query builder", async () => await db().from(orders).where(orders.id.eq(1)).firstOrFail()],
        ["read by the repository outside any request scope", async (repository) => await repository.findOrFail(1)],
    ])("a row %s is refused, since the unit of work holds no record of it", async (_description, readRow) => {
        bindDatabase();
        const repository = new OrderRepository();
        const row = await readRow(repository);

        const refusal = await runInTestRequestScope(async () => FailureCapture.thrown(() => repository.persisted(row as never), RowNotPersistedError));

        expect(refusal.code).toBe("database-row-not-persisted");
        expect(refusal.tableName).toBe("orders");
        expect(refusal.message).toContain("persisted() was called on a row of table 'orders' that the unit of work holds no record of");
        expect(refusal.message).toContain("Call commit() first, then persisted(row).");
    });

    test("outside any request scope no commit's deletion is known, so a row the unit of work holds no record of is refused with RowNotPersistedError", async () => {
        bindDatabase();
        const repository = new OrderRepository();
        const order = await repository.findOrFail(1);

        const refusal = FailureCapture.thrown(() => repository.persisted(order), RowNotPersistedError);

        expect(refusal.code).toBe("database-row-not-persisted");
    });

    test("a row a commit of this request deleted is refused with UntrackedRowError: deleted-by-commit, since it has no stored columns left", async () => {
        const database = bindDatabase();
        const repository = new OrderRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const order = await repository.findOrFail(1);

            repository.remove(order);
            await database.engine.commit();

            return FailureCapture.thrown(() => repository.persisted(order), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["deleted-by-commit", "orders", null]);
        expect(refusal.message).toContain("The unit of work no longer holds a row of table 'orders': a commit of this request deleted its stored row");
        expect(database.writeStatements()).toEqual(['delete from "orders" where "orders"."id" = any($1)']);
    });

    test("Regression: a row this request loaded through a repository of another table is refused as other-table, naming both tables, rather than handed back typed as this table's row", async () => {
        bindDatabase();
        const writerRepository = new WriterRepository();
        const essayRepository = new EssayRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const writer = await writerRepository.findOrFail(1);

            return FailureCapture.thrown(() => essayRepository.persisted(writer), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.otherTableName, refusal.entityName]).toEqual(["other-table", "essays", "writers", null]);
        expect(refusal.message).toContain(
            "The unit of work cannot take a row of table 'writers' through a repository of table 'essays': an object is written, " +
            "handed back by persisted(), or given relations by load(), only through a repository of the table it belongs to"
        );
    });

    test("a row a relation load tracked is handed back by its own table's repository and refused by another's", async () => {
        bindDatabase();
        const writerRepository = new WriterRepository();
        const essayRepository = new EssayRepository();

        const outcome = await runInTestRequestScope(async () =>
        {
            const essay = await essayRepository.with(essayRepository.relations.writer).findOrFail(1);
            const relatedWriter = essay.writer;

            if (relatedWriter === null)
            {
                throw new Error("The held essay names a held writer.");
            }

            return {
                handedBack: writerRepository.persisted(relatedWriter) === relatedWriter,
                refusal: FailureCapture.thrown(() => essayRepository.persisted(relatedWriter as never), UntrackedRowError),
            };
        });

        expect(outcome.handedBack).toBe(true);
        expect([outcome.refusal.reason, outcome.refusal.otherTableName]).toEqual(["other-table", "writers"]);
    });

    test("a row another table repository over the same table loaded is handed back: a row belongs to its table, not to the repository that read it", async () => {
        bindDatabase();
        const essayRepository = new EssayRepository();
        const essayArchive = new EssayArchiveRepository();

        await runInTestRequestScope(async () =>
        {
            const archivedEssay = await essayArchive.findOrFail(1);

            expect(essayRepository.persisted(archivedEssay)).toBe(archivedEssay);
        });
    });

    test("a make() row of another table is refused as other-table before its commit, rather than as a row that is not persisted yet", async () => {
        bindDatabase();
        const writerRepository = new WriterRepository();
        const essayRepository = new EssayRepository();

        const refusal = await runInTestRequestScope(() =>
            FailureCapture.thrown(() => essayRepository.persisted(writerRepository.make({ note: "not committed" })), UntrackedRowError)
        );

        expect([refusal.reason, refusal.tableName, refusal.otherTableName]).toEqual(["other-table", "essays", "writers"]);
    });

    test("Regression: a make() row committed through its own table is handed back there and still refused through a repository of another table", async () => {
        const database = bindDatabase();
        const writerRepository = new WriterRepository();
        const essayRepository = new EssayRepository();

        const outcome = await runInTestRequestScope(async () =>
        {
            const madeWriter = writerRepository.make({ note: "committed as a writer" });

            writerRepository.stage(madeWriter);
            await database.engine.commit();

            return {
                handedBack: writerRepository.persisted(madeWriter) === madeWriter,
                refusal: FailureCapture.thrown(() => essayRepository.persisted(madeWriter), UntrackedRowError),
            };
        });

        expect(outcome.handedBack).toBe(true);
        expect([outcome.refusal.reason, outcome.refusal.tableName, outcome.refusal.otherTableName]).toEqual(["other-table", "essays", "writers"]);
        expect(database.insertedRowsSoFar().map((insertedRow) => insertedRow.tableName)).toEqual(["writers"]);
    });

    test("Regression: an aggregate root this request loaded from the table is refused as tracked-elsewhere, since an entity is no row", async () => {
        bindDatabase();
        const writerRepository = new WriterRepository();
        const writerAggregates = new WriterAggregateRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const writer = await writerAggregates.findOrFail(1);

            return FailureCapture.thrown(() => writerRepository.persisted(writer as never), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.otherTableName, refusal.entityName]).toEqual(["tracked-elsewhere", "writers", null, "Writer"]);
        expect(refusal.message).toContain(
            "The unit of work cannot take an entity of class 'Writer' (table 'writers') through this repository: this request " +
            "already holds the object through another repository of the same table"
        );
    });

    test("an entity staged new through the aggregate repository of another table is refused as other-table, named by its class, rather than as a row not yet persisted", async () => {
        bindDatabase();
        const essayRepository = new EssayRepository();
        const writerAggregates = new WriterAggregateRepository();

        const refusal = await runInTestRequestScope(() =>
        {
            const writer = Writer.create("Staged");

            writerAggregates.stage(writer);

            return FailureCapture.thrown(() => essayRepository.persisted(writer as never), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.otherTableName, refusal.entityName]).toEqual(["other-table", "essays", "writers", "Writer"]);
        expect(refusal.message).toContain("cannot take an entity of class 'Writer' (table 'writers') through a repository of table 'essays'");
    });

    test("an entity staged new through the aggregate repository of this table is refused as tracked-elsewhere, named by its class", async () => {
        bindDatabase();
        const writerRepository = new WriterRepository();
        const writerAggregates = new WriterAggregateRepository();

        const refusal = await runInTestRequestScope(() =>
        {
            const writer = Writer.create("Staged");

            writerAggregates.stage(writer);

            return FailureCapture.thrown(() => writerRepository.persisted(writer as never), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.otherTableName, refusal.entityName]).toEqual(["tracked-elsewhere", "writers", null, "Writer"]);
    });
});

describe("a row a commit of this request deleted keeps the place it was deleted from", () => {
    test("Regression: given to a repository of another table, it is refused as other-table, naming both tables, and nothing is INSERTed, even where the application assigns the key", async () => {
        const database = bindDatabase();
        const writerRepository = new WriterRepository();
        const essayRepository = new EssayRepository();
        const noticeRepository = new NoticeRepository();

        const outcome = await runInTestRequestScope(async () =>
        {
            const writer = await writerRepository.findOrFail(1);

            writerRepository.hardDelete(writer);
            await database.engine.commit();

            const writesAfterTheDelete = database.writeStatements().length;

            // Each compiles with no cast: a writer row holds every column
            // an essay row requires, and a notice row's two columns.
            const refusals = [
                FailureCapture.thrown(() => essayRepository.persisted(writer), UntrackedRowError),
                FailureCapture.thrown(() => essayRepository.stage(writer), UntrackedRowError),
                FailureCapture.thrown(() => noticeRepository.stage(writer), UntrackedRowError),
                FailureCapture.thrown(() => noticeRepository.persisted(writer), UntrackedRowError),
            ];

            await database.engine.commit();

            return { refusals: refusals, laterWrites: database.writeStatements().slice(writesAfterTheDelete) };
        });

        expect(outcome.refusals.map((refusal) => [refusal.reason, refusal.tableName, refusal.otherTableName])).toEqual([
            ["other-table", "essays", "writers"],
            ["other-table", "essays", "writers"],
            ["other-table", "notices", "writers"],
            ["other-table", "notices", "writers"],
        ]);
        expect(outcome.refusals[0]?.message).toContain("cannot take a row of table 'writers' through a repository of table 'essays'");
        expect(outcome.laterWrites).toEqual([]);
    });

    test("given to a repository of its own table, it is still refused as deleted-by-commit, and through an aggregate repository of that table as tracked-elsewhere, named as a row", async () => {
        const database = bindDatabase();
        const writerRepository = new WriterRepository();
        const writerAggregates = new WriterAggregateRepository();

        const refusals = await runInTestRequestScope(async () =>
        {
            const writer = await writerRepository.findOrFail(1);

            writerRepository.hardDelete(writer);
            await database.engine.commit();

            return [
                FailureCapture.thrown(() => writerRepository.stage(writer), UntrackedRowError),
                FailureCapture.thrown(() => writerAggregates.stage(writer as unknown as Writer), UntrackedRowError),
            ];
        });

        expect(refusals.map((refusal) => [refusal.reason, refusal.tableName, refusal.entityName])).toEqual([
            ["deleted-by-commit", "writers", null],
            ["tracked-elsewhere", "writers", null],
        ]);
        expect(refusals[1]?.message).toContain("cannot take a row of table 'writers' through this repository");
    });

    test("an aggregate root a commit deleted is refused through the table's own row repository as tracked-elsewhere, named by its class", async () => {
        const database = bindDatabase();
        const writerRepository = new WriterRepository();
        const writerAggregates = new WriterAggregateRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const writer = await writerAggregates.findOrFail(1);

            writerAggregates.hardDelete(writer);
            await database.engine.commit();

            return FailureCapture.thrown(() => writerRepository.stage(writer as never), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["tracked-elsewhere", "writers", "Writer"]);
    });
});

describe("a value read off a row is no row of its own", () => {
    test("Regression: a document read off a loaded row, staged through a repository whose rows share its keys, is refused before any SQL, so nothing is INSERTed and the document keeps only its own keys", async () => {
        const database = bindDatabase();
        const sketchRepository = new SketchRepository();
        const essayRepository = new EssayRepository();

        const outcome = await runInTestRequestScope(async () =>
        {
            const sketch = await sketchRepository.findOrFail(1);
            const outline = sketch.outline;

            if (outline === null)
            {
                throw new Error("The held sketch has an outline.");
            }

            // Compiles with no cast: the document's type shares a column with an essay row.
            const refusal = FailureCapture.thrown(() => essayRepository.stage(outline), UntrackedRowError);

            await database.engine.commit();

            return { refusal: refusal, writes: database.writeStatements(), outlineAfter: JSON.stringify(sketch.outline) };
        });

        expect([outcome.refusal.reason, outcome.refusal.tableName, outcome.refusal.otherTableName, outcome.refusal.entityName])
            .toEqual(["value-of-another-object", "essays", null, null]);
        expect(outcome.refusal.message).toContain("cannot take a value read off an object it handed out");
        expect(outcome.writes).toEqual([]);
        expect(outcome.outlineAfter).toBe('{"note":"from the outline"}');
    });

    test.each([...STAGING_VERBS])("%s() of such a document is refused as value-of-another-object, and stages nothing", async (verb) => {
        const database = bindDatabase();
        const sketchRepository = new SketchRepository();
        const essayRepository = new EssayRepository();

        const outcome = await runInTestRequestScope(async () =>
        {
            const outline = (await sketchRepository.findOrFail(1)).outline;

            if (outline === null)
            {
                throw new Error("The held sketch has an outline.");
            }

            const refusal = FailureCapture.thrown(() => callStagingVerb(essayRepository, verb, outline), UntrackedRowError);

            await database.engine.commit();

            return { refusal: refusal, writes: database.writeStatements() };
        });

        expect([outcome.refusal.reason, outcome.refusal.tableName]).toEqual(["value-of-another-object", "essays"]);
        expect(outcome.writes).toEqual([]);
    });

    test("a document is refused through the repository of the table it was read off, through an aggregate repository, and read off a row make() made", async () => {
        bindDatabase();
        const sketchRepository = new SketchRepository();
        const essayRepository = new EssayRepository();
        const writerAggregates = new WriterAggregateRepository();

        const refusals = await runInTestRequestScope(async () =>
        {
            const outline = (await sketchRepository.findOrFail(1)).outline;
            const madeOutline = sketchRepository.make({ outline: { note: "made" } }).outline;

            if (outline === null || madeOutline === null || madeOutline === undefined)
            {
                throw new Error("Both sketches have an outline.");
            }

            return [
                FailureCapture.thrown(() => sketchRepository.stage(outline as never), UntrackedRowError),
                FailureCapture.thrown(() => writerAggregates.stage(outline as never), UntrackedRowError),
                FailureCapture.thrown(() => essayRepository.stage(madeOutline), UntrackedRowError),
            ];
        });

        expect(refusals.map((refusal) => [refusal.reason, refusal.tableName, refusal.entityName])).toEqual([
            ["value-of-another-object", "sketches", null],
            ["value-of-another-object", "writers", null],
            ["value-of-another-object", "essays", null],
        ]);
    });

    test("persisted() of such a document is refused as value-of-another-object, rather than handed back or refused as a row not yet persisted", async () => {
        bindDatabase();
        const sketchRepository = new SketchRepository();
        const essayRepository = new EssayRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const outline = (await sketchRepository.findOrFail(1)).outline;

            if (outline === null)
            {
                throw new Error("The held sketch has an outline.");
            }

            return FailureCapture.thrown(() => essayRepository.persisted(outline), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName]).toEqual(["value-of-another-object", "essays"]);
    });

    test("load() of such a document is refused before any SQL, so no relation is set inside it", async () => {
        const database = bindDatabase();
        const sketchRepository = new SketchRepository();
        const essayRepository = new EssayRepository();

        const outcome = await runInTestRequestScope(async () =>
        {
            const sketch = await sketchRepository.findOrFail(1);
            const outline = sketch.outline;

            if (outline === null)
            {
                throw new Error("The held sketch has an outline.");
            }

            const statementsBefore = database.statements().length;
            const refusal = await FailureCapture.rejection(async () => await essayRepository.load(outline as never, essayRepository.relations.writer), UntrackedRowError);

            return { refusal: refusal, statementsSent: database.statements().length - statementsBefore, outlineAfter: JSON.stringify(sketch.outline) };
        });

        expect([outcome.refusal.reason, outcome.refusal.tableName]).toEqual(["value-of-another-object", "essays"]);
        expect(outcome.statementsSent).toBe(0);
        expect(outcome.outlineAfter).toBe('{"note":"from the outline"}');
    });
});

describe("load() takes only rows of its own table", () => {
    test("Regression: a row of another table whose columns this table's rows share is refused as other-table before any SQL, and gets no relations", async () => {
        const database = bindDatabase();
        const essayRepository = new EssayRepository();
        const draftRepository = new DraftRepository();

        const outcome = await runInTestRequestScope(async () =>
        {
            const essay = await essayRepository.findOrFail(1);
            const statementsBefore = database.statements().length;
            // Compiles with no cast: an essay row has every column a draft row has.
            const refusal = await FailureCapture.rejection(async () => await draftRepository.load(essay, draftRepository.relations.writer), UntrackedRowError);

            return { refusal: refusal, statementsSent: database.statements().length - statementsBefore, holdsWriter: Object.hasOwn(essay, "writer") };
        });

        expect([outcome.refusal.reason, outcome.refusal.tableName, outcome.refusal.otherTableName]).toEqual(["other-table", "drafts", "essays"]);
        expect(outcome.refusal.message).toContain("or given relations by load(), only through a repository of the table it belongs to");
        expect(outcome.statementsSent).toBe(0);
        expect(outcome.holdsWriter).toBe(false);
    });

    test("a row made for another table, and an aggregate root of this table, are refused as other-table and tracked-elsewhere, each named by its own mapping", async () => {
        bindDatabase();
        const essayRepository = new EssayRepository();
        const draftRepository = new DraftRepository();
        const writerRepository = new WriterRepository();
        const writerAggregates = new WriterAggregateRepository();

        const refusals = await runInTestRequestScope(async () =>
        {
            const madeEssay = essayRepository.make({ title: "Made as an essay" });
            const writer = await writerAggregates.findOrFail(1);

            return [
                await FailureCapture.rejection(async () => await draftRepository.load(madeEssay as never, draftRepository.relations.writer), UntrackedRowError),
                await FailureCapture.rejection(async () => await writerRepository.load(writer as never), UntrackedRowError),
            ];
        });

        expect(refusals.map((refusal) => [refusal.reason, refusal.tableName, refusal.otherTableName, refusal.entityName])).toEqual([
            ["other-table", "drafts", "essays", null],
            ["tracked-elsewhere", "writers", null, "Writer"],
        ]);
    });

    test("a row of the table any repository of it loaded, and a row read with the query builder, load their relations", async () => {
        bindDatabase();
        const essayRepository = new EssayRepository();
        const essayArchive = new EssayArchiveRepository();

        const loadedNames = await runInTestRequestScope(async () =>
        {
            const archivedEssay = await essayArchive.findOrFail(1);
            const builderEssay = await db().from(essays).where(essays.id.eq(1)).firstOrFail();
            const [withWriter] = await essayRepository.load([archivedEssay], essayRepository.relations.writer);
            const builderWithWriter = await essayRepository.load(builderEssay as never, essayRepository.relations.writer);

            return [withWriter?.writer?.name, (builderWithWriter as { writer: { name: string } | null }).writer?.name];
        });

        expect(loadedNames).toEqual(["Ada", "Ada"]);
    });
});
