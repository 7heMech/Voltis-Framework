import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { EntityNotFoundError } from "@voltis/modules/Database/Errors/EntityNotFoundError";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { UnitOfWorkUnavailableError } from "@voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { bigserial } from "@voltis/modules/Database/Schema/Helpers/bigserial";
import { citext } from "@voltis/modules/Database/Schema/Helpers/citext";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { smallint } from "@voltis/modules/Database/Schema/Helpers/smallint";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import { varchar } from "@voltis/modules/Database/Schema/Helpers/varchar";
import { vector } from "@voltis/modules/Database/Schema/Helpers/vector";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Identity } from "@voltis/modules/Domain/Identity";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { RepositoryKey } from "@voltis/modules/Database/Orm/Types/RepositoryKey";
import type { TableReference } from "@voltis/modules/Database/Schema/TableReference";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";

/**
 * How a table repository's finders treat the key they are given. A key
 * the server cannot read as its column's type — an integer out of
 * range or not an integer, a malformed uuid, text holding a NUL or a
 * lone surrogate — is one no row holds, so `find()` answers `null`,
 * `findOrFail()` throws its not-found error and `findMany()` skips it,
 * with no statement sent: sent, it would fail with a server error where
 * "not found" is the honest answer, and inside a transaction it would
 * doom the whole transaction. On an integer, uuid or text key, a cell
 * that is not a string, a number, a bigint or a boolean — an array,
 * which a bracketed query parameter such as `?id[]=1&id[]=2` gives, a
 * `Date`, bytes, any other object — is not looked up either, whatever
 * its string form, and is answered the same way. Every key a finder
 * looks up is sent as it was written, never rewritten into another
 * spelling. A table type that lost its marks to a hand-written
 * annotation shows neither its key's columns nor how many there are,
 * so a bare string, number or bigint cell and an object both compile,
 * and the finder checks the form of every key against the key's
 * columns at the call.
 */

const accounts = table("accounts", { id: idPrimaryKey(), email: text() });
const seats = table("seats", { id: integer().primaryKey(), label: text() });
const tokens = table("tokens", { id: uuid().primaryKey(), label: text() });
const codes = table("codes", { code: text().primaryKey(), label: text() });
const memberships = table(
    "memberships",
    { teamId: integer(), userId: integer(), role: text() },
    { primaryKey: ["teamId", "userId"] }
);
const badges = table("badges", { id: smallint().primaryKey(), label: text() });
const tallies = table("tallies", { id: serial().primaryKey(), label: text() });
const events = table("events", { id: bigserial().primaryKey(), label: text() });
const slugs = table("slugs", { slug: varchar(40).primaryKey(), label: text() });
const handles = table("handles", { handle: citext().primaryKey(), label: text() });
const shelves = table("shelves", { shelfNumber: integer(), label: text() }, { primaryKey: ["shelfNumber"] });
const placements = table(
    "placements",
    { shelfNumber: integer(), slot: integer(), label: text() },
    { primaryKey: ["shelfNumber", "slot"] }
);

// Keys the primaryKey option names, through a hand-written annotation
// that carries no marks, so neither table type shows its key.
const unmarkedShelves: TableReference<"shelves", (typeof shelves)["$definitions"]> = shelves;
const unmarkedPlacements: TableReference<"placements", (typeof placements)["$definitions"]> = placements;

// Composite keys with a column of a type the key judge does not model.
const passages = table(
    "passages",
    { tenantId: integer(), embedding: vector(3), body: text() },
    { primaryKey: ["tenantId", "embedding"] }
);
const readings = table(
    "readings",
    { sensorId: integer(), takenAt: timestamptz(), reading: text() },
    { primaryKey: ["sensorId", "takenAt"] }
);

const CANONICAL_UUID = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";

class AccountRepository extends TableRepository<typeof accounts>
{
    protected readonly table = accounts;
}

class SeatRepository extends TableRepository<typeof seats>
{
    protected readonly table = seats;
}

class TokenRepository extends TableRepository<typeof tokens>
{
    protected readonly table = tokens;
}

class CodeRepository extends TableRepository<typeof codes>
{
    protected readonly table = codes;
}

class MembershipRepository extends TableRepository<typeof memberships>
{
    protected readonly table = memberships;
}

class BadgeRepository extends TableRepository<typeof badges>
{
    protected readonly table = badges;
}

class TallyRepository extends TableRepository<typeof tallies>
{
    protected readonly table = tallies;
}

class EventRepository extends TableRepository<typeof events>
{
    protected readonly table = events;
}

class SlugRepository extends TableRepository<typeof slugs>
{
    protected readonly table = slugs;
}

class HandleRepository extends TableRepository<typeof handles>
{
    protected readonly table = handles;
}

class UnmarkedShelfRepository extends TableRepository<typeof unmarkedShelves>
{
    protected readonly table = unmarkedShelves;
}

class UnmarkedPlacementRepository extends TableRepository<typeof unmarkedPlacements>
{
    protected readonly table = unmarkedPlacements;
}

class PassageRepository extends TableRepository<typeof passages>
{
    protected readonly table = passages;
}

class ReadingRepository extends TableRepository<typeof readings>
{
    protected readonly table = readings;
}

class Account extends AggregateRoot<number>
{
    private readonly email: string;

    private constructor(identity: Identity<number>, email: string)
    {
        super(identity);
        this.email = email;
    }

    public static reconstitute(id: number, email: string): Account
    {
        return new Account(Identity.of(id), email);
    }

    public getEmail(): string
    {
        return this.email;
    }
}

/** The aggregate over the accounts table, whose finders are the table repository's. */
class AccountAggregateRepository extends AggregateRepository<typeof accounts, Account>
{
    protected readonly table = accounts;

    protected toDomain(row: InferRow<typeof accounts>): Account
    {
        return Account.reconstitute(row.id, row.email);
    }

    protected toRow(account: Account): InferInsert<typeof accounts>
    {
        return { email: account.getEmail() };
    }
}

/** A value object whose string form is a key, as `String()` writes it. */
class KeyText
{
    private readonly keyText: string;

    public constructor(keyText: string)
    {
        this.keyText = keyText;
    }

    public toString(): string
    {
        return this.keyText;
    }
}

class AccountMissingError extends Error
{
    public constructor()
    {
        super("No such account.");
        this.name = "AccountMissingError";
    }
}

/** An account repository whose not-found error is the application's own. */
class OwnErrorAccountRepository extends AccountRepository
{
    protected override notFoundError(_key: RepositoryKey<typeof accounts>, _statementText: string): Error
    {
        return new AccountMissingError();
    }
}

/** A finder of any repository, called with a key of any type. */
type KeyedFinder = {
    find(key: never): Promise<unknown>;
    findOrFail(key: never, options?: { readonly notFound?: () => Error }): Promise<unknown>;
    findMany(keys: readonly never[]): Promise<readonly unknown[]>;
};

/**
 * A route parameter arrives as a string whatever its key column's type,
 * so these cases pass keys the finders' types refuse, as an app's
 * untyped input does.
 */
function withAnyKey(repository: object): KeyedFinder
{
    return repository as KeyedFinder;
}

const boundDatabases: FakeOrmDatabase[] = [];
const boundScriptedDatabases: FakeDatabase[] = [];

function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind();

    boundDatabases.push(database);

    return database;
}

/**
 * A fake that answers every select from `tableName` with one stored
 * row, as the server answers each spelling it reads as that row's key,
 * however the key was written. The cells are keyed by projection
 * alias, in the table's column order.
 */
function bindDatabaseStoring(tableName: string, storedCells: DatabaseRow): FakeDatabase
{
    const database = FakeDatabase.bind({ withUnitOfWork: true, fallbackApplicationName: "voltis-key-tests" });

    boundScriptedDatabases.push(database);
    database.prepareEachConnection((fakeConnection) =>
    {
        // Fresh row objects on every execution, as a real server sends.
        fakeConnection.scriptComputedResultFor(`from "${tableName}"`, () => ({
            rows: [{ ...storedCells }],
            affectedCount: 1,
            columnNames: Object.keys(storedCells),
        }));
    });

    return database;
}

/**
 * Keys the server cannot read as their column's type, for each kind of
 * key column the finders judge. Each is one no row holds.
 */
const UNREADABLE_KEYS: readonly [string, () => object, unknown][] = [
    ["a word, for an int8 key", () => new AccountRepository(), "abc"],
    ["a fraction written as text, for an int8 key", () => new AccountRepository(), "1.5"],
    ["a fraction, for an int8 key", () => new AccountRepository(), 1.5],
    ["NaN, for an int8 key", () => new AccountRepository(), Number.NaN],
    ["one past int8's maximum", () => new AccountRepository(), "9223372036854775808"],
    ["the empty string, for an int8 key", () => new AccountRepository(), ""],
    ["one past int4's maximum, for an int4 key", () => new SeatRepository(), 2_147_483_648],
    ["the same, written in hexadecimal", () => new SeatRepository(), "0x80000000"],
    ["a malformed uuid", () => new TokenRepository(), "not-a-uuid"],
    ["a number, for a uuid key", () => new TokenRepository(), 5],
    ["a uuid followed by NUL", () => new TokenRepository(), `${CANONICAL_UUID}\u0000`],
    ["text holding NUL, for a text key", () => new CodeRepository(), "a\u0000b"],
    ["text holding a lone surrogate, for a text key", () => new CodeRepository(), "code-\uD800"],
    ["one past int2's maximum, for an int2 key", () => new BadgeRepository(), 32_768],
    ["one past int4's maximum, for a serial key", () => new TallyRepository(), 2_147_483_648],
    ["one below int8's minimum, for a bigserial key", () => new EventRepository(), "-9223372036854775809"],
    ["a fraction written as text, for a bigserial key", () => new EventRepository(), "7.0"],
    ["text holding NUL, for a varchar key", () => new SlugRepository(), "slug\u0000"],
    ["text holding a lone surrogate, for a citext key", () => new HandleRepository(), "\uDFFFhandle"],
];

/**
 * Key cells that are not strings, numbers, bigints or booleans, for each
 * kind of key column the finders judge. The finders look none of them
 * up, whatever its string form. Sent, an array would reach the server as
 * an array literal and a `Date` as a timestamp, which an integer or uuid
 * key refuses, failing the statement; bytes, which the driver sends in
 * binary, and an array or a `Date` on a text key, the server could read,
 * but none of them is a key a finder takes; and several have a string
 * form that is a key a request could hold.
 */
const NON_SCALAR_KEYS: readonly [string, () => object, unknown][] = [
    ["an array of strings, as the bracketed query parameter ?id[]=1&id[]=2 gives, for an int8 key", () => new AccountRepository(), ["1", "2"]],
    ["an array holding the key, whose string form is the key, for an int8 key", () => new AccountRepository(), [1]],
    ["an empty array, for an int8 key", () => new AccountRepository(), []],
    ["a nested array, for an int8 key", () => new AccountRepository(), [["1"]]],
    ["a Date, for an int8 key", () => new AccountRepository(), new Date(0)],
    ["bytes, for an int8 key", () => new AccountRepository(), new Uint8Array([0x31])],
    ["a Map, for an int8 key", () => new AccountRepository(), new Map([["id", 1]])],
    ["a boxed string holding the key, for an int8 key", () => new AccountRepository(), new String("1")],
    ["an object whose string form is the key, for an int8 key", () => new AccountRepository(), new KeyText("1")],
    ["a promise of the key, for an int8 key", () => new AccountRepository(), Promise.resolve(1)],
    ["a symbol, for an int8 key", () => new AccountRepository(), Symbol("1")],
    ["a function, for an int8 key", () => new AccountRepository(), () => 1],
    ["a column of the table, for an int8 key", () => new AccountRepository(), accounts.id],
    ["an array holding the key, for an int4 key", () => new SeatRepository(), [12]],
    ["a Date, for an int4 key", () => new SeatRepository(), new Date(0)],
    ["an array holding the key, for an int2 key", () => new BadgeRepository(), [3]],
    ["a Date, for a serial key", () => new TallyRepository(), new Date(0)],
    ["an array holding the key, for a bigserial key", () => new EventRepository(), ["40"]],
    ["an array holding a uuid, for a uuid key", () => new TokenRepository(), [CANONICAL_UUID]],
    ["a Date, for a uuid key", () => new TokenRepository(), new Date(0)],
    ["sixteen bytes, a uuid's binary size, for a uuid key", () => new TokenRepository(), new Uint8Array(16)],
    ["an object whose string form is a uuid, for a uuid key", () => new TokenRepository(), new KeyText(CANONICAL_UUID)],
    ["an array holding the key, for a text key", () => new CodeRepository(), ["code"]],
    ["a Date, for a text key", () => new CodeRepository(), new Date(0)],
    ["bytes of valid UTF-8, for a text key", () => new CodeRepository(), new Uint8Array([0x61])],
    ["an object whose string form is the key, for a text key", () => new CodeRepository(), new KeyText("code")],
    ["an array holding the key, for a varchar key", () => new SlugRepository(), ["slug"]],
    ["a Date, for a citext key", () => new HandleRepository(), new Date(0)],
];

/**
 * Key cells that are not strings, numbers, bigints or booleans and have
 * no string form at all: `String()` of each throws. The first is what
 * `request.query.get('id')` gives for `?id[][a]=1`: an array holding a
 * null-prototype object.
 */
const STRINGLESS_KEYS: readonly [string, () => object, unknown][] = [
    ["an array holding a null-prototype object, as ?id[][a]=1 gives, for an int8 key", () => new AccountRepository(), [Object.assign(Object.create(null) as object, { a: "1" })]],
    ["an invalid Date, for an int8 key", () => new AccountRepository(), new Date(Number.NaN)],
    ["an array holding a symbol, for an int8 key", () => new AccountRepository(), [Symbol("1")]],
    ["an invalid Date, for a uuid key", () => new TokenRepository(), new Date(Number.NaN)],
    ["an array holding a null-prototype object, for a text key", () => new CodeRepository(), [Object.create(null) as object]],
];

/** What `work` throws, failing the test when it throws nothing. */
async function rejectionOf(work: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await work();
    }
    catch (rejection)
    {
        return rejection;
    }

    throw new Error("Expected the lookup to throw, but it returned.");
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }

    for (const database of boundScriptedDatabases.splice(0))
    {
        await database.release();
    }
});

describe("a key the server cannot read is one no row holds: not found, with no statement sent", () => {
    test.each<[string, () => object, unknown]>([...UNREADABLE_KEYS])("find() of %s is null", async (_description, buildRepository, key) => {
        const database = bindDatabase();
        const repository = withAnyKey(buildRepository());

        const found = await runInTestRequestScope(async () => await repository.find(key as never));

        expect(found).toBeNull();
        expect(database.statements()).toEqual([]);
    });

    test.each<[string, () => object, unknown]>([...UNREADABLE_KEYS])("findOrFail() of %s throws EntityNotFoundError, and findMany() skips it", async (_description, buildRepository, key) => {
        const database = bindDatabase();
        const repository = withAnyKey(buildRepository());

        const { refusal, foundMany } = await runInTestRequestScope(async () => ({
            refusal: await rejectionOf(async () => await repository.findOrFail(key as never)),
            foundMany: await repository.findMany([key] as never[]),
        }));

        expect(refusal).toBeInstanceOf(EntityNotFoundError);
        expect(foundMany).toEqual([]);
        expect(database.statements()).toEqual([]);
    });

    // Regression: the builder's value check refused a lone surrogate as a
    // malformed bind, so find() threw QueryBuildError instead of finding
    // nothing.
    test("a lone surrogate is not found rather than refused, inside a request scope and outside one alike", async () => {
        bindDatabase();
        const repository = withAnyKey(new CodeRepository());

        expect(await repository.find("\uDC00" as never)).toBeNull();
        expect(await runInTestRequestScope(async () => await repository.find("\uDC00" as never))).toBeNull();
    });

    test("findOrFail() throws EntityNotFoundError naming the same lookup statement a readable key that matched nothing names", async () => {
        bindDatabase();
        const repository = withAnyKey(new AccountRepository());

        const unreadableRefusal = await rejectionOf(async () => await repository.findOrFail("abc" as never));
        const readableRefusal = await rejectionOf(async () => await repository.findOrFail(404 as never));

        expect(unreadableRefusal).toBeInstanceOf(EntityNotFoundError);
        expect((unreadableRefusal as EntityNotFoundError).code).toBe("database-entity-not-found");
        expect((unreadableRefusal as EntityNotFoundError).operation).toBe("findOrFail()");
        expect((unreadableRefusal as EntityNotFoundError).tableName).toBe("accounts");
        expect((unreadableRefusal as EntityNotFoundError).sql).toBe((readableRefusal as EntityNotFoundError).sql);
        expect((unreadableRefusal as EntityNotFoundError).message).toContain("No row of table 'accounts' matched");
        expect((unreadableRefusal as EntityNotFoundError).message).not.toContain("abc");
    });

    test("findOrFail() of a lone surrogate names the lookup statement too, built from its placeholder alone", async () => {
        const database = bindDatabase();
        const repository = withAnyKey(new CodeRepository());

        const refusal = await rejectionOf(async () => await repository.findOrFail("\uD800" as never));

        expect(refusal).toBeInstanceOf(EntityNotFoundError);
        expect((refusal as EntityNotFoundError).sql).toContain('"codes"."code" = $1');
        expect(database.statements()).toEqual([]);
    });

    test("findOrFail()'s not-found error keeps its precedence: the call's notFound, then the repository's notFoundError(), then EntityNotFoundError", async () => {
        bindDatabase();
        const ownErrorRepository = withAnyKey(new OwnErrorAccountRepository());
        const callError = new Error("The call's own error.");

        expect(await rejectionOf(async () => await ownErrorRepository.findOrFail("abc" as never, { notFound: () => callError }))).toBe(callError);
        expect(await rejectionOf(async () => await ownErrorRepository.findOrFail("abc" as never))).toBeInstanceOf(AccountMissingError);
        expect(await rejectionOf(async () => await withAnyKey(new AccountRepository()).findOrFail("abc" as never))).toBeInstanceOf(EntityNotFoundError);
    });

    test("findMany() leaves the unreadable keys out of its one query, and sends none when every key is unreadable", async () => {
        const database = bindDatabase().hold("accounts", [{ id: 1, email: "a@example.test" }, { id: 2, email: "b@example.test" }]);
        const repository = withAnyKey(new AccountRepository());

        const found = await runInTestRequestScope(async () => await repository.findMany([1, "abc", 1.5, 2] as never[]));

        expect(found.length).toBe(2);
        expect(database.statements().length).toBe(1);
        expect(database.statements()[0]?.parameters).toEqual([[1, 2]]);

        const noneFound = await runInTestRequestScope(async () => await repository.findMany(["abc", "1.5", ""] as never[]));

        expect(noneFound).toEqual([]);
        expect(database.statements().length).toBe(1);
    });

    test("a composite key with one unreadable cell is not found, though its other cell is readable", async () => {
        const database = bindDatabase();
        const repository = withAnyKey(new MembershipRepository());

        expect(await runInTestRequestScope(async () => await repository.find({ teamId: "abc", userId: 1 } as never))).toBeNull();
        expect(database.statements()).toEqual([]);
    });

    test("a composite key with one unreadable cell makes findOrFail() throw and findMany() skip it, while the readable composite keys beside it are read", async () => {
        const database = bindDatabase().hold("memberships", [{ team_id: 7, user_id: 1, role: "owner" }]);
        const repository = withAnyKey(new MembershipRepository());

        const { refusal, foundMany } = await runInTestRequestScope(async () => ({
            refusal: await rejectionOf(async () => await repository.findOrFail({ teamId: 7, userId: 2_147_483_648 } as never)),
            foundMany: await repository.findMany([{ teamId: 7, userId: "1.5" }, { teamId: 7, userId: 1 }] as never[]),
        }));

        expect(refusal).toBeInstanceOf(EntityNotFoundError);
        expect(foundMany).toHaveLength(1);
        // Only the readable key reached the one query.
        expect(database.statements().map((statement) => statement.parameters)).toEqual([[7, 1]]);
    });

    test("a lookup in a request scope that has ended is still refused as ended, whatever its key", async () => {
        bindDatabase();
        const repository = withAnyKey(new AccountRepository());
        const store = new RequestScopedInstanceStore();

        store.dispose({ outcome: "completed" });

        const refusal = await runInTestRequestScope(async () => await rejectionOf(async () => await repository.find("abc" as never)), { store: store });

        expect(refusal).toBeInstanceOf(UnitOfWorkUnavailableError);
        expect((refusal as UnitOfWorkUnavailableError).reason).toBe("scope-ended");
    });
});

// Regression: a key cell that was not a string, a number, a bigint or a
// boolean passed the finders' key judge as unjudged and was bound as
// given, so an array or a Date reached the server, which refuses one for
// an integer or uuid key, failing the statement and any transaction
// around it; and its string form was looked up in the identity map, so
// an array holding a held row's key found the held object.
describe("on an integer, uuid or text key, a key cell that is not a string, a number, a bigint or a boolean is not looked up: not found, with no statement sent", () => {
    test.each<[string, () => object, unknown]>([...NON_SCALAR_KEYS])("find() of %s is null", async (_description, buildRepository, key) => {
        const database = bindDatabase();
        const repository = withAnyKey(buildRepository());

        const found = await runInTestRequestScope(async () => await repository.find(key as never));

        expect(found).toBeNull();
        expect(database.statements()).toEqual([]);
    });

    test.each<[string, () => object, unknown]>([...NON_SCALAR_KEYS])("findOrFail() of %s throws EntityNotFoundError, and findMany() skips it", async (_description, buildRepository, key) => {
        const database = bindDatabase();
        const repository = withAnyKey(buildRepository());

        const { refusal, foundMany } = await runInTestRequestScope(async () => ({
            refusal: await rejectionOf(async () => await repository.findOrFail(key as never)),
            foundMany: await repository.findMany([key] as never[]),
        }));

        expect(refusal).toBeInstanceOf(EntityNotFoundError);
        expect((refusal as EntityNotFoundError).code).toBe("database-entity-not-found");
        expect(foundMany).toEqual([]);
        expect(database.statements()).toEqual([]);
    });

    test("an array holding a held row's own key does not find the held object: the key is judged before the identity map is asked", async () => {
        const database = bindDatabase().hold("accounts", [{ id: 1, email: "a@example.test" }]);
        const repository = withAnyKey(new AccountRepository());

        await runInTestRequestScope(async () =>
        {
            const held = await repository.findOrFail(1 as never);

            expect(await repository.find(["1"] as never)).toBeNull();
            expect(await repository.find([1] as never)).toBeNull();
            expect(await rejectionOf(async () => await repository.findOrFail([1] as never))).toBeInstanceOf(EntityNotFoundError);
            expect(await repository.findMany([[1], ["1"]] as never[])).toEqual([]);
            // The held row is still found by its key, from the identity map.
            expect(await repository.find(1 as never)).toBe(held);
        });

        expect(database.statements()).toHaveLength(1);
    });

    test("a Date whose ISO text is a held text key does not find the held object", async () => {
        const epochText = new Date(0).toISOString();
        const database = bindDatabase().hold("codes", [{ code: epochText, label: "epoch" }]);
        const repository = withAnyKey(new CodeRepository());

        await runInTestRequestScope(async () =>
        {
            const held = await repository.findOrFail(epochText as never);

            expect(await repository.find(new Date(0) as never)).toBeNull();
            expect(await repository.find(epochText as never)).toBe(held);
        });

        expect(database.statements()).toHaveLength(1);
    });

    // A key the builder cannot bind — a Map, a promise, an array holding a
    // lone surrogate — or a column, which the builder would compare the
    // key column with, must still give the lookup's own statement text.
    test.each<[string, unknown]>([
        ["an array", ["needle-in-the-key"]],
        ["a Date", new Date(0)],
        ["a Map", new Map([["code", "needle-in-the-key"]])],
        ["a promise", Promise.resolve("needle-in-the-key")],
        ["an array holding a lone surrogate", ["needle-in-the-key\uD800"]],
        ["a symbol", Symbol("needle-in-the-key")],
        ["a column of the table", codes.code],
    ])("findOrFail() of %s names the statement a readable key that matched nothing names, and never the key", async (_description, key) => {
        const database = bindDatabase();
        const repository = withAnyKey(new CodeRepository());

        const nonScalarRefusal = await rejectionOf(async () => await repository.findOrFail(key as never));
        const readableRefusal = await rejectionOf(async () => await repository.findOrFail("absent" as never));

        expect(nonScalarRefusal).toBeInstanceOf(EntityNotFoundError);
        expect((nonScalarRefusal as EntityNotFoundError).operation).toBe("findOrFail()");
        expect((nonScalarRefusal as EntityNotFoundError).tableName).toBe("codes");
        expect((nonScalarRefusal as EntityNotFoundError).sql).toBe((readableRefusal as EntityNotFoundError).sql);
        expect((nonScalarRefusal as EntityNotFoundError).sql).toContain('"codes"."code" = $1');
        expect((nonScalarRefusal as EntityNotFoundError).message).not.toContain("needle-in-the-key");
        // Only the readable key's lookup reached the fake.
        expect(database.statements()).toHaveLength(1);
    });

    test("findMany() leaves the non-scalar keys out of its one query, beside the readable keys it sends, and sends none when every key is non-scalar", async () => {
        const database = bindDatabase().hold("accounts", [
            { id: 1, email: "a@example.test" },
            { id: 2, email: "b@example.test" },
            { id: 3, email: "c@example.test" },
        ]);
        const repository = withAnyKey(new AccountRepository());

        const found = await runInTestRequestScope(async () => await repository.findMany([1, ["2"], new Date(0), 3, [1, 2], new Map()] as never[]));

        expect(found).toHaveLength(2);
        expect(database.statements()).toHaveLength(1);
        expect(database.statements()[0]?.parameters).toEqual([[1, 3]]);

        const noneFound = await runInTestRequestScope(async () => await repository.findMany([["1"], new Date(0), new Uint8Array([0x31])] as never[]));

        expect(noneFound).toEqual([]);
        expect(database.statements()).toHaveLength(1);
    });

    test.each<[string, unknown]>([
        ["an array in one cell", { teamId: [7], userId: 1 }],
        ["a Date in one cell", { teamId: 7, userId: new Date(0) }],
        ["a plain object in one cell", { teamId: 7, userId: { value: 1 } }],
    ])("a composite key with %s is not found by find() or findOrFail() and is skipped by findMany(), which sends the readable composite key beside it", async (_description, key) => {
        const database = bindDatabase().hold("memberships", [{ team_id: 7, user_id: 1, role: "owner" }]);
        const repository = withAnyKey(new MembershipRepository());

        const { found, refusal, foundMany } = await runInTestRequestScope(async () => ({
            found: await repository.find(key as never),
            refusal: await rejectionOf(async () => await repository.findOrFail(key as never)),
            foundMany: await repository.findMany([key, { teamId: 7, userId: 1 }] as never[]),
        }));

        expect(found).toBeNull();
        expect(refusal).toBeInstanceOf(EntityNotFoundError);
        expect(foundMany).toHaveLength(1);
        // Only the readable composite key reached the one query.
        expect(database.statements().map((statement) => statement.parameters)).toEqual([[7, 1]]);
    });

    test("a non-scalar key is not found outside a request scope either, since the judge reads no request state", async () => {
        const database = bindDatabase();
        const repository = withAnyKey(new AccountRepository());

        expect(await repository.find([1] as never)).toBeNull();
        expect(await rejectionOf(async () => await repository.findOrFail(new Date(0) as never))).toBeInstanceOf(EntityNotFoundError);
        expect(await repository.findMany([["1"]] as never[])).toEqual([]);
        expect(database.statements()).toEqual([]);
    });

    test("an aggregate repository's finders answer the same, since both tiers share them", async () => {
        const database = bindDatabase();
        const repository = withAnyKey(new AccountAggregateRepository());

        const { found, refusal, foundMany } = await runInTestRequestScope(async () => ({
            found: await repository.find(["1"] as never),
            refusal: await rejectionOf(async () => await repository.findOrFail(new Date(0) as never)),
            foundMany: await repository.findMany([[1], new Map()] as never[]),
        }));

        expect(found).toBeNull();
        expect(refusal).toBeInstanceOf(EntityNotFoundError);
        expect(foundMany).toEqual([]);
        expect(database.statements()).toEqual([]);
    });

    // Regression: a key's string form was taken before the judge ran, so a
    // cell with none threw TypeError or RangeError out of the finder where
    // "not found" was the answer.
    test.each<[string, () => object, unknown]>([...STRINGLESS_KEYS])("a cell with no string form — %s — is not found either: the cell is judged before any string form is taken", async (_description, buildRepository, key) => {
        const database = bindDatabase();
        const repository = withAnyKey(buildRepository());

        const { found, refusal, foundMany } = await runInTestRequestScope(async () => ({
            found: await repository.find(key as never),
            refusal: await rejectionOf(async () => await repository.findOrFail(key as never)),
            foundMany: await repository.findMany([key] as never[]),
        }));

        expect(found).toBeNull();
        expect(refusal).toBeInstanceOf(EntityNotFoundError);
        expect((refusal as EntityNotFoundError).code).toBe("database-entity-not-found");
        expect(foundMany).toEqual([]);
        expect(database.statements()).toEqual([]);
    });

    test("a composite key with a cell that has no string form is not found by find() or findOrFail(), and findMany() skips it beside the readable composite key it sends", async () => {
        const database = bindDatabase().hold("memberships", [{ team_id: 7, user_id: 1, role: "owner" }]);
        const repository = withAnyKey(new MembershipRepository());

        const { found, refusal, foundMany } = await runInTestRequestScope(async () => ({
            found: await repository.find({ teamId: 7, userId: [Symbol("1")] } as never),
            refusal: await rejectionOf(async () => await repository.findOrFail({ teamId: new Date(Number.NaN), userId: 1 } as never)),
            foundMany: await repository.findMany([{ teamId: 7, userId: [Object.create(null) as object] }, { teamId: 7, userId: 1 }] as never[]),
        }));

        expect(found).toBeNull();
        expect(refusal).toBeInstanceOf(EntityNotFoundError);
        expect(foundMany).toHaveLength(1);
        // Only the readable composite key reached the one query.
        expect(database.statements().map((statement) => statement.parameters)).toEqual([[7, 1]]);
    });

    // Regression: the not-found text of a composite key was built over the
    // first cell's stand-in alone, so a cell the builder cannot bind, or a
    // column, in any later position reached the builder. Each odd cell is
    // tried in each position, so no position is left unbuilt.
    test.each<[string, Record<string, unknown>]>([
        ["a Map as its first cell", { teamId: new Map([["teamId", 7]]), userId: 404 }],
        ["a Map as its second cell", { teamId: 7, userId: new Map([["userId", 404]]) }],
        ["a promise as its first cell", { teamId: Promise.resolve(7), userId: 404 }],
        ["a promise as its second cell", { teamId: 7, userId: Promise.resolve(404) }],
        ["a column of the table as its first cell", { teamId: memberships.teamId, userId: 404 }],
        ["a column of the table as its second cell", { teamId: 7, userId: memberships.userId }],
        ["an array holding a lone surrogate as its first cell", { teamId: ["\uD800"], userId: 404 }],
        ["an array holding a lone surrogate as its second cell", { teamId: 7, userId: ["\uD800"] }],
    ])("findOrFail() of a composite key with %s names the statement a readable composite key that matched nothing names", async (_description, key) => {
        const database = bindDatabase();
        const repository = withAnyKey(new MembershipRepository());

        const nonScalarRefusal = await rejectionOf(async () => await repository.findOrFail(key as never));
        const readableRefusal = await rejectionOf(async () => await repository.findOrFail({ teamId: 7, userId: 404 } as never));

        expect(nonScalarRefusal).toBeInstanceOf(EntityNotFoundError);
        expect((nonScalarRefusal as EntityNotFoundError).sql).toBe((readableRefusal as EntityNotFoundError).sql);
        expect((nonScalarRefusal as EntityNotFoundError).sql).toContain('"memberships"."team_id" = $1 and "memberships"."user_id" = $2');
        // Only the readable key's lookup reached the fake.
        expect(database.statements()).toHaveLength(1);
    });

    // Regression: the not-found text was built over the empty string in
    // every key cell, and a vector column's comparison takes an array
    // alone, so a composite key with a vector cell and an unreadable
    // integer cell threw QueryBuildError instead of finding nothing.
    test.each<[string, Record<string, unknown>]>([
        ["a word in its integer cell", { tenantId: "abc", embedding: [1, 2, 3] }],
        ["an array in its integer cell", { tenantId: [7], embedding: [1, 2, 3] }],
    ])("a composite key with a vector cell and %s is not found, its not-found text built over the vector cell as given", async (_description, key) => {
        const database = bindDatabase();
        const repository = withAnyKey(new PassageRepository());

        const { found, refusal, foundMany } = await runInTestRequestScope(async () => ({
            found: await repository.find(key as never),
            refusal: await rejectionOf(async () => await repository.findOrFail(key as never)),
            foundMany: await repository.findMany([key] as never[]),
        }));

        expect(found).toBeNull();
        expect(refusal).toBeInstanceOf(EntityNotFoundError);
        expect(foundMany).toEqual([]);
        expect(database.statements()).toEqual([]);

        const readableRefusal = await rejectionOf(async () => await repository.findOrFail({ tenantId: 404, embedding: [1, 2, 3] } as never));

        expect((refusal as EntityNotFoundError).sql).toBe((readableRefusal as EntityNotFoundError).sql);
        expect((refusal as EntityNotFoundError).sql).toContain('"passages"."tenant_id" = $1 and "passages"."embedding" = $2::vector');
    });

    test("a key cell of a type the judge does not model is sent as given beside readable cells, whatever its kind, and the server decides", async () => {
        const database = bindDatabase();
        const passageRepository = withAnyKey(new PassageRepository());
        const readingRepository = withAnyKey(new ReadingRepository());

        await runInTestRequestScope(async () =>
        {
            expect(await passageRepository.find({ tenantId: 7, embedding: [1, 2, 3] } as never)).toBeNull();
            expect(await readingRepository.find({ sensorId: 7, takenAt: "not a time" } as never)).toBeNull();
            expect(await readingRepository.find({ sensorId: 7, takenAt: new Date(0) } as never)).toBeNull();
        });

        expect(database.statements()).toHaveLength(3);
        expect(database.statements()[1]?.parameters).toEqual([7, "not a time", 1]);
        expect(database.statements()[2]?.parameters).toEqual([7, new Date(0), 1]);
    });

    test("a composite key's cell of a type the judge does not model keeps its value in the not-found text, a string made well-formed for it, when another cell is unreadable", async () => {
        const database = bindDatabase();
        const repository = withAnyKey(new ReadingRepository());

        const unreadableRefusal = await rejectionOf(async () => await repository.findOrFail({ sensorId: "abc", takenAt: "2026-10-28T09:00:00Z\uD800" } as never));

        expect(unreadableRefusal).toBeInstanceOf(EntityNotFoundError);
        expect(database.statements()).toEqual([]);

        const readableRefusal = await rejectionOf(async () => await repository.findOrFail({ sensorId: 404, takenAt: "2026-10-28T09:00:00Z" } as never));

        expect((unreadableRefusal as EntityNotFoundError).sql).toBe((readableRefusal as EntityNotFoundError).sql);
        expect((unreadableRefusal as EntityNotFoundError).sql).toContain('"readings"."sensor_id" = $1 and "readings"."taken_at" = $2');
    });
});

describe("a key the server can read is sent as written, never rewritten", () => {
    test.each<[string, () => object, unknown]>([
        ["leading zeros, for an int8 key", () => new AccountRepository(), "01"],
        ["a plus sign", () => new AccountRepository(), "+1"],
        ["a leading space", () => new AccountRepository(), " 1"],
        ["a hexadecimal spelling", () => new AccountRepository(), "0x10"],
        ["negative zero", () => new AccountRepository(), -0],
        ["int4's minimum, for an int4 key", () => new SeatRepository(), -2_147_483_648],
        ["an uppercase uuid", () => new TokenRepository(), CANONICAL_UUID.toUpperCase()],
        ["a braced uuid", () => new TokenRepository(), `{${CANONICAL_UUID}}`],
        ["a text key with a leading zero, which is its own key", () => new CodeRepository(), "01"],
    ])("%s reaches the server as the bound value it was", async (_description, buildRepository, key) => {
        const database = bindDatabase();
        const repository = withAnyKey(buildRepository());

        await runInTestRequestScope(async () => await repository.find(key as never));

        expect(database.statements().length).toBe(1);
        // The key is the first bind; the lookup's `limit 1` is the second.
        expect(database.statements()[0]?.parameters[0]).toBe(key);
    });
});

describe("a readable spelling of a held row's key finds the object the request holds", () => {
    // Each spelling misses the identity map, which holds the row under the
    // key it was stored with, so it costs one query, sent as written; the
    // row the server answers is the held one, so the held object comes back.
    test.each<[string, () => object, string, DatabaseRow, unknown, unknown]>([
        ["leading zeros, for an int8 key", () => new AccountRepository(), "accounts", { c0: 1, c1: "a@example.test" }, 1, "01"],
        ["a plus sign", () => new AccountRepository(), "accounts", { c0: 1, c1: "a@example.test" }, 1, "+1"],
        ["a leading space", () => new AccountRepository(), "accounts", { c0: 1, c1: "a@example.test" }, 1, " 1"],
        ["a trailing tab", () => new AccountRepository(), "accounts", { c0: 1, c1: "a@example.test" }, 1, "1\t"],
        ["a hexadecimal spelling", () => new AccountRepository(), "accounts", { c0: 1, c1: "a@example.test" }, 1, "0x1"],
        ["an octal spelling", () => new AccountRepository(), "accounts", { c0: 1, c1: "a@example.test" }, 1, "0o1"],
        ["a binary spelling", () => new AccountRepository(), "accounts", { c0: 1, c1: "a@example.test" }, 1, "0b1"],
        ["leading zeros, for an int4 key", () => new SeatRepository(), "seats", { c0: 12, c1: "12A" }, 12, "012"],
        ["a plus sign, for an int2 key", () => new BadgeRepository(), "badges", { c0: 3, c1: "gold" }, 3, "+3"],
        ["leading zeros, for a bigserial key read as a string", () => new EventRepository(), "events", { c0: "40", c1: "launch" }, "40", "0040"],
        ["an uppercase uuid", () => new TokenRepository(), "tokens", { c0: CANONICAL_UUID, c1: "token" }, CANONICAL_UUID, CANONICAL_UUID.toUpperCase()],
        ["a braced uuid", () => new TokenRepository(), "tokens", { c0: CANONICAL_UUID, c1: "token" }, CANONICAL_UUID, `{${CANONICAL_UUID}}`],
        ["a uuid without hyphens", () => new TokenRepository(), "tokens", { c0: CANONICAL_UUID, c1: "token" }, CANONICAL_UUID, CANONICAL_UUID.replaceAll("-", "")],
        ["a composite key with a cell's leading zero", () => new MembershipRepository(), "memberships", { c0: 7, c1: 1, c2: "owner" }, { teamId: 7, userId: 1 }, { teamId: "07", userId: 1 }],
    ])("%s: find(), findOrFail() and findMany() each send it as written and hand back the held object", async (_description, buildRepository, tableName, storedCells, storedKey, spelling) => {
        const database = bindDatabaseStoring(tableName, storedCells);
        const repository = withAnyKey(buildRepository());

        await runInTestRequestScope(async () =>
        {
            const held = await repository.findOrFail(storedKey as never);

            expect(await repository.find(spelling as never)).toBe(held);
            expect(await repository.findOrFail(spelling as never)).toBe(held);
            expect(await repository.findMany([spelling] as never[])).toEqual([held]);
        });

        const lookups = database.statements().filter((statement) => statement.text.includes(`from "${tableName}"`));
        const spellingCells = typeof spelling === "object" && spelling !== null ? Object.values(spelling) : [spelling];

        expect(lookups).toHaveLength(4);

        for (const lookup of lookups.slice(1))
        {
            expect(lookup.parameters.flat()).toEqual(expect.arrayContaining(spellingCells));
        }
    });

    test("a text key is matched exactly as written: '01' and '1' are two keys, two rows and two objects", async () => {
        const database = bindDatabase().hold("codes", [{ code: "1", label: "one" }, { code: "01", label: "zero one" }]);
        const repository = withAnyKey(new CodeRepository());

        await runInTestRequestScope(async () =>
        {
            const { one, zeroOne } = await (async () => ({
                one: await repository.find("1" as never) as { readonly label: string } | null,
                zeroOne: await repository.find("01" as never) as { readonly label: string } | null,
            }))();

            expect(one?.label).toBe("one");
            expect(zeroOne?.label).toBe("zero one");
            expect(zeroOne).not.toBe(one);
            expect(database.statements().map((statement) => statement.parameters[0])).toEqual(["1", "01"]);
        });
    });
});

describe("a composite key's findMany() and the 65,535 parameters one statement can bind", () => {
    test("each key binds a parameter per key column, so 32,768 two-column keys are refused with QueryBuildError before any SQL: a finder's keys are not split", async () => {
        const database = bindDatabase();
        const repository = withAnyKey(new MembershipRepository());
        const keys = Array.from({ length: 32_768 }, (_, index) => ({ teamId: 1, userId: index + 1 }));

        const refusal = await runInTestRequestScope(async () => await rejectionOf(async () => await repository.findMany(keys as never[])));

        expect(refusal).toBeInstanceOf(QueryBuildError);
        expect((refusal as QueryBuildError).message).toContain("the statement binds 65536 parameters, more than the 65535 one PostgreSQL statement can carry");
        expect(database.statements()).toEqual([]);
    });
});

describe("a table type that shows no key takes either form of key, and the key's own columns decide at the call", () => {
    // These calls carry no cast: the annotated table types take a bare
    // cell and an object alike, so each compiles. Regression: they took
    // an object alone, which a one-column key refuses, so no lookup on
    // such a type both compiled and ran.
    test("a one-column key is found by its bare cell through find(), findOrFail() and findMany(), each sending the cell as given", async () => {
        const database = bindDatabase().hold("shelves", [{ shelf_number: 4, label: "top" }, { shelf_number: 5, label: "bottom" }]);
        const repository = new UnmarkedShelfRepository();

        await runInTestRequestScope(async () =>
        {
            const top = await repository.find(4);
            const bottom = await repository.findOrFail(5);
            const both = await repository.findMany([4, 5]);

            expect(top?.label).toBe("top");
            expect(bottom.label).toBe("bottom");
            expect(both).toHaveLength(2);
            expect(top).toBe(both[0]);
            expect(bottom).toBe(both[1]);
        });

        // Each lookup's key is its first bind, and findMany()'s one array.
        expect(database.statements().map((statement) => statement.parameters[0])).toEqual([4, 5, [4, 5]]);
    });

    test("a composite key is found by its object, which keeps its form though the type shows no key", async () => {
        const database = bindDatabase().hold("placements", [{ shelf_number: 4, slot: 1, label: "left" }]);
        const repository = new UnmarkedPlacementRepository();

        await runInTestRequestScope(async () =>
        {
            const left = await repository.find({ shelfNumber: 4, slot: 1 });
            const many = await repository.findMany([{ shelfNumber: 4, slot: 1 }]);

            expect(left?.label).toBe("left");
            expect(many).toHaveLength(1);
            expect(left).toBe(many[0]);
            // The identity map answers a held row's key, so this sends nothing.
            expect(left).toBe(await repository.findOrFail({ shelfNumber: 4, slot: 1 }));
        });

        expect(database.statements().map((statement) => statement.parameters.slice(0, 2))).toEqual([[4, 1], [4, 1]]);
    });

    test("a cell of another column's type compiles too, and is judged against the key column: a word for an integer key is not found, with nothing sent", async () => {
        const database = bindDatabase().hold("shelves", [{ shelf_number: 4, label: "top" }]);
        const repository = new UnmarkedShelfRepository();

        const { found, foundMany } = await runInTestRequestScope(async () => ({
            found: await repository.find("top"),
            foundMany: await repository.findMany(["top"]),
        }));

        expect(found).toBeNull();
        expect(foundMany).toEqual([]);
        expect(database.statements()).toEqual([]);
    });

    test.each<[string, (repository: UnmarkedShelfRepository) => Promise<unknown>]>([
        ["find()", async (repository) => await repository.find({ shelfNumber: 4 })],
        ["findOrFail()", async (repository) => await repository.findOrFail({ shelfNumber: 4 })],
        ["findMany()", async (repository) => await repository.findMany([{ shelfNumber: 4 }])],
    ])("an object for a one-column key compiles, and %s refuses it at the call with QueryBuildError naming the key column, before any SQL", async (operation, findByAnObject) => {
        const database = bindDatabase().hold("shelves", [{ shelf_number: 4, label: "top" }]);

        const refusal = await runInTestRequestScope(async () =>
            await FailureCapture.rejection(async () => await findByAnObject(new UnmarkedShelfRepository()), QueryBuildError)
        );

        expect(refusal.message).toContain(`${operation} takes the value of the key column 'shelfNumber' of 'shelves'`);
        expect(database.statements()).toEqual([]);
    });

    test.each<[string, (repository: UnmarkedPlacementRepository) => Promise<unknown>]>([
        ["find()", async (repository) => await repository.find(4)],
        ["findOrFail()", async (repository) => await repository.findOrFail(4)],
        ["findMany()", async (repository) => await repository.findMany([4])],
    ])("a bare cell for a composite key compiles, and %s refuses it at the call with QueryBuildError naming every key column, before any SQL", async (operation, findByACell) => {
        const database = bindDatabase().hold("placements", [{ shelf_number: 4, slot: 1, label: "left" }]);

        const refusal = await runInTestRequestScope(async () =>
            await FailureCapture.rejection(async () => await findByACell(new UnmarkedPlacementRepository()), QueryBuildError)
        );

        expect(refusal.message).toContain(`${operation} takes an object naming every key column of 'placements' and nothing else: 'shelfNumber', 'slot'`);
        expect(database.statements()).toEqual([]);
    });

    // Each object compiles, since every cell of the object form is
    // optional. The second leaves a key column out with the count of
    // names right, and the third names every key column and one more, so
    // each is refused by one of the two checks alone.
    test.each<[string, (repository: UnmarkedPlacementRepository) => Promise<unknown>]>([
        ["naming one of its key columns", async (repository) => await repository.find({ shelfNumber: 4 })],
        ["naming another column in place of a key column", async (repository) => await repository.find({ shelfNumber: 4, label: "left" })],
        ["naming a column besides every key column", async (repository) => await repository.find({ shelfNumber: 4, slot: 1, label: "left" })],
    ])("an object %s for a composite key compiles, and find() refuses it at the call with QueryBuildError naming every key column, before any SQL", async (_description, findByAnObject) => {
        const database = bindDatabase().hold("placements", [{ shelf_number: 4, slot: 1, label: "left" }]);

        const refusal = await runInTestRequestScope(async () =>
            await FailureCapture.rejection(async () => await findByAnObject(new UnmarkedPlacementRepository()), QueryBuildError)
        );

        expect(refusal.message).toContain("find() takes an object naming every key column of 'placements' and nothing else: 'shelfNumber', 'slot'");
        expect(database.statements()).toEqual([]);
    });

    // A list mixing the two forms compiles, so findMany() checks the form
    // of every key it is given, never the first alone: each list below
    // opens with a key of the right form, and its wrong one comes after.
    test("findMany() refuses an object after a bare cell for a one-column key with QueryBuildError naming the key column, before any SQL", async () => {
        const database = bindDatabase().hold("shelves", [{ shelf_number: 4, label: "top" }, { shelf_number: 5, label: "bottom" }]);

        const refusal = await runInTestRequestScope(async () =>
            await FailureCapture.rejection(async () => await new UnmarkedShelfRepository().findMany([4, { shelfNumber: 5 }]), QueryBuildError)
        );

        expect(refusal.message).toContain("findMany() takes the value of the key column 'shelfNumber' of 'shelves'");
        expect(database.statements()).toEqual([]);
    });

    test("findMany() refuses a bare cell after an object for a composite key with QueryBuildError naming every key column, before any SQL", async () => {
        const database = bindDatabase().hold("placements", [{ shelf_number: 4, slot: 1, label: "left" }]);

        const refusal = await runInTestRequestScope(async () =>
            await FailureCapture.rejection(async () => await new UnmarkedPlacementRepository().findMany([{ shelfNumber: 4, slot: 1 }, 4]), QueryBuildError)
        );

        expect(refusal.message).toContain("findMany() takes an object naming every key column of 'placements' and nothing else: 'shelfNumber', 'slot'");
        expect(database.statements()).toEqual([]);
    });
});
