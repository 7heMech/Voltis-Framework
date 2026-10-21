import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { EntityNotFoundError } from "@voltis/modules/Database/Errors/EntityNotFoundError";
import { UnitOfWorkUnavailableError } from "@voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { RepositoryKey } from "@voltis/modules/Database/Orm/Types/RepositoryKey";

/**
 * How a table repository's finders treat the key they are given. A key
 * the server cannot read as its column's type — an integer out of
 * range or not an integer, a malformed uuid, text holding a NUL or a
 * lone surrogate — is one no row holds, so `find()` answers `null`,
 * `findOrFail()` throws its not-found error and `findMany()` skips it,
 * with no statement sent: sent, it would fail with a server error where
 * "not found" is the honest answer, and inside a transaction it would
 * doom the whole transaction. Every key the server reads is sent as it
 * was written, never rewritten into another spelling.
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

function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind();

    boundDatabases.push(database);

    return database;
}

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
});

describe("a key the server cannot read is one no row holds: not found, with no statement sent", () => {
    test.each<[string, () => object, unknown]>([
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
    ])("find() of %s is null", async (_description, buildRepository, key) => {
        const database = bindDatabase();
        const repository = withAnyKey(buildRepository());

        const found = await runInTestRequestScope(async () => await repository.find(key as never));

        expect(found).toBeNull();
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
