import { afterEach, describe, expect, test } from "bun:test";

import { EntityNotFoundError } from "@voltis/modules/Database/Errors/EntityNotFoundError";
import { RepositoryDefinitionError } from "@voltis/modules/Database/Errors/RepositoryDefinitionError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Identity } from "@voltis/modules/Domain/Identity";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { RedactionSentinels } from "@voltis/modules/Testing/Internal/Assertions/RedactionSentinels";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { RepositoryKey } from "@voltis/modules/Database/Orm/Types/RepositoryKey";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";

/**
 * How a table repository's finders read: a row the request already
 * holds is answered from the request's identity map, through either
 * pin and any spelling of its key that normalises to the same, so a
 * row is one object per request; a pin chooses the side of the
 * connection a read goes to and nothing else; a repository holds no
 * request's state, so one instance serves every request; and a table's
 * row and an aggregate over the same row are two mappings, each
 * written only through its own repository.
 *
 * The fake answers a select by its first key comparison alone, so
 * ordering is pinned by the statement sent.
 */

const accounts = table("accounts", { id: idPrimaryKey(), email: text() });
const ledgers = table("ledgers", { id: bigint().primaryKey(), label: text() });
const posts = table("posts", { id: idPrimaryKey(), title: text(), ...softDeletes() }, { softDeletes: true });
const auditLines = table("audit_lines", { message: text() });
const memberships = table(
    "memberships",
    { teamId: integer(), userId: integer(), role: text() },
    { primaryKey: ["teamId", "userId"] }
);

class AccountRowRepository extends TableRepository<typeof accounts>
{
    protected readonly table = accounts;
}

class AccountMissingError extends Error
{
    public constructor()
    {
        super("No such account.");
        this.name = "AccountMissingError";
    }
}

/** An account repository whose not-found error is the application's own, recording what it was asked with. */
class OwnErrorAccountRepository extends AccountRowRepository
{
    public readonly notFoundRequests: { readonly key: RepositoryKey<typeof accounts>; readonly statementText: string }[] = [];

    protected override notFoundError(key: RepositoryKey<typeof accounts>, statementText: string): Error
    {
        this.notFoundRequests.push({ key: key, statementText: statementText });

        return new AccountMissingError();
    }
}

class LedgerRepository extends TableRepository<typeof ledgers>
{
    protected readonly table = ledgers;
}

class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;
}

class AuditLineRepository extends TableRepository<typeof auditLines>
{
    protected readonly table = auditLines;
}

class MembershipRepository extends TableRepository<typeof memberships>
{
    protected readonly table = memberships;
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

/** The aggregate over the same table the row repository reads. */
class AccountRepository extends AggregateRepository<typeof accounts, Account>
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

const boundDatabases: FakeOrmDatabase[] = [];

/** A fresh fake per case, holding three accounts in key order, so every statement a case reads is its own. */
function bindDatabase(options: { readonly withReadReplica?: boolean } = {}): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind(options).hold("accounts", [
        { id: 1, email: "first@example.test" },
        { id: 2, email: "second@example.test" },
        { id: 3, email: "third@example.test" },
    ]);

    boundDatabases.push(database);

    return database;
}

/** A statement a case sent, as text and parameters. */
type SentStatement = { readonly text: string; readonly parameters: readonly unknown[] };

/** The selects a case sent from `tableName`. */
function selectsFrom(database: FakeOrmDatabase, tableName: string): readonly SentStatement[]
{
    return database.statements()
        .filter((statement) => statement.text.startsWith("select ") && statement.text.includes(`from "${tableName}"`))
        .map((statement) => ({ text: statement.text, parameters: statement.parameters }));
}

/**
 * A key the finder's type refuses, as an app's untyped input passes it:
 * a route parameter arrives as a string whatever its column's type.
 */
function untypedKey<KeyType>(key: unknown): KeyType
{
    return key as KeyType;
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("a row the request holds is answered from its identity map", () => {
    test("find() and findOrFail() of a held row return the object the request holds, through either pin and any spelling of its key that normalises to the same, with no further query", async () => {
        const database = bindDatabase();
        const repository = new AccountRowRepository();

        await runInTestRequestScope(async () =>
        {
            const held = await repository.findOrFail(2);
            const answers = [
                await repository.find(2),
                await repository.find(untypedKey<number>("2")),
                await repository.read.find(2),
                await repository.write.find(untypedKey<number>("2")),
                await repository.read.findOrFail(2),
                await repository.write.findOrFail(2),
            ];

            for (const answer of answers)
            {
                expect(answer).toBe(held);
            }
        });

        expect(selectsFrom(database, "accounts")).toHaveLength(1);
    });

    test("a row read through a pinned view is the object an unpinned read and the other pin return: a pin chooses a side, never a second identity map", async () => {
        bindDatabase({ withReadReplica: true });
        const repository = new AccountRowRepository();

        await runInTestRequestScope(async () =>
        {
            const readThroughReadSide = await repository.read.findOrFail(1);

            expect(await repository.find(1)).toBe(readThroughReadSide);
            expect(await repository.write.find(1)).toBe(readThroughReadSide);
        });
    });

    test("two find() calls for one row under Promise.all both miss the identity map, so two reads are sent, and both hand back one object", async () => {
        const database = bindDatabase();
        const repository = new AccountRowRepository();

        const [firstAnswer, secondAnswer] = await runInTestRequestScope(async () => await Promise.all([repository.find(1), repository.find(1)]));

        expect(firstAnswer).not.toBeNull();
        expect(secondAnswer).toBe(firstAnswer);
        expect(selectsFrom(database, "accounts")).toHaveLength(2);
    });

    test("one repository instance serves every request: each request gets an object of its own for a row, read by its own query", async () => {
        const database = bindDatabase();
        const repository = new AccountRowRepository();

        const firstRequestObjects = await runInTestRequestScope(async () => [await repository.find(1), await repository.find(1)]);
        const secondRequestObjects = await runInTestRequestScope(async () => [await repository.find(1), await repository.find(1)]);

        expect(firstRequestObjects[1]).toBe(firstRequestObjects[0] as NonNullable<(typeof firstRequestObjects)[0]>);
        expect(secondRequestObjects[1]).toBe(secondRequestObjects[0] as NonNullable<(typeof secondRequestObjects)[0]>);
        expect(secondRequestObjects[0]).not.toBe(firstRequestObjects[0]);
        expect(selectsFrom(database, "accounts")).toHaveLength(2);
    });
});

describe("a key finder when no row matches", () => {
    test("find() of a readable key no row has is null, after its one query", async () => {
        const database = bindDatabase();

        expect(await runInTestRequestScope(async () => await new AccountRowRepository().find(404))).toBeNull();
        expect(selectsFrom(database, "accounts").map((select) => select.parameters)).toEqual([[404, 1]]);
    });

    test("findOrFail() throws the call's notFound first, then the repository's notFoundError(), then EntityNotFoundError", async () => {
        bindDatabase();
        const ownErrorRepository = new OwnErrorAccountRepository();
        const callError = new Error("The call's own error.");

        const withNotFound = await runInTestRequestScope(async () => await FailureCapture.rejection(async () => await ownErrorRepository.findOrFail(404, { notFound: () => callError })));
        const withOverride = await runInTestRequestScope(async () => await FailureCapture.rejection(async () => await ownErrorRepository.findOrFail(404), AccountMissingError));
        const withDefault = await runInTestRequestScope(async () => await FailureCapture.rejection(async () => await new AccountRowRepository().findOrFail(404), EntityNotFoundError));

        expect(withNotFound).toBe(callError);
        expect(withOverride.name).toBe("AccountMissingError");
        expect(withDefault.code).toBe("database-entity-not-found");
        // The call's notFound decided the first lookup, so the override
        // was asked once, by the second.
        expect(ownErrorRepository.notFoundRequests).toHaveLength(1);
    });

    test("EntityNotFoundError names findOrFail() as its call and advises the key finders' own verbs", async () => {
        bindDatabase();

        const refusal = await runInTestRequestScope(async () => await FailureCapture.rejection(async () => await new AccountRowRepository().findOrFail(404), EntityNotFoundError));

        expect(refusal.operation).toBe("findOrFail()");
        expect(refusal.message).toEndWith(
            "Use find() for lookups that may legitimately match nothing, or pass notFound to findOrFail() to throw an error of your own."
        );
    });

    test("notFoundError() is handed the key as the call gave it and the statement that matched nothing, which EntityNotFoundError names in its place", async () => {
        bindDatabase();
        const ownErrorRepository = new OwnErrorAccountRepository();

        await runInTestRequestScope(async () => await FailureCapture.rejection(async () => await ownErrorRepository.findOrFail(404), AccountMissingError));

        const defaultRefusal = await runInTestRequestScope(async () => await FailureCapture.rejection(async () => await new AccountRowRepository().findOrFail(404), EntityNotFoundError));

        expect(ownErrorRepository.notFoundRequests).toEqual([{ key: 404, statementText: defaultRefusal.sql }]);
        expect(defaultRefusal.sql).toContain('where "accounts"."id" = $1 limit $2');
        expect(defaultRefusal.tableName).toBe("accounts");
    });

    test("a call's notFound is asked only when no row matches", async () => {
        bindDatabase();
        let notFoundCalls = 0;

        await runInTestRequestScope(async () =>
        {
            const found = await (async () => await new AccountRowRepository().findOrFail(1, {
                notFound: () =>
                {
                    notFoundCalls += 1;

                    return new Error("Never thrown.");
                },
            }))();

            expect(found.id).toBe(1);
            expect(notFoundCalls).toBe(0);
        });
    });

    test("EntityNotFoundError never carries the key it looked for", async () => {
        bindDatabase();
        const sentinels = new RedactionSentinels();
        const plantedKey = sentinels.plant("a findOrFail() key");

        const refusal = await runInTestRequestScope(async () =>
            await FailureCapture.rejection(async () => await new LedgerRepository().findOrFail(plantedKey), EntityNotFoundError)
        );

        sentinels.assertAbsentFromError(refusal);
    });
});

describe("findMany() and all()", () => {
    test("findMany() sends one query for every key, ordered by key, with the keys bound as given, and hands back the objects the request holds", async () => {
        const database = bindDatabase();
        const repository = new AccountRowRepository();

        await runInTestRequestScope(async () =>
        {
            const { held, found } = await (async () =>
            {
                const heldAccount = await repository.findOrFail(2);

                return { held: heldAccount, found: await repository.findMany([3, 2]) };
            })();

            const [, manyRead] = selectsFrom(database, "accounts");

            expect(manyRead?.text).toEndWith(' where "accounts"."id" = any($1) order by "accounts"."id" asc');
            expect(manyRead?.parameters).toEqual([[3, 2]]);
            expect(found.find((account) => account.id === 2)).toBe(held);
        });
    });

    test("findMany() hands back one object per row, a key repeated or spelled twice included, and skips the keys no row has", async () => {
        bindDatabase();
        const repository = new AccountRowRepository();

        await runInTestRequestScope(async () =>
        {
            const found = await repository.findMany([1, untypedKey<number>("1"), 1, 404]);

            expect(found.map((account) => account.id)).toEqual([1]);
        });
    });

    test("findMany() of no keys is an empty list, with no query", async () => {
        const database = bindDatabase();

        expect(await runInTestRequestScope(async () => await new AccountRowRepository().findMany([]))).toEqual([]);
        expect(database.statements()).toEqual([]);
    });

    test("all() reads every row ordered by key, and hands them back tracked", async () => {
        const database = bindDatabase();
        const repository = new AccountRowRepository();

        await runInTestRequestScope(async () =>
        {
            const { everyAccount, found } = await (async () =>
            {
                const readAccounts = await repository.all();

                return { everyAccount: readAccounts, found: await repository.find(3) };
            })();

            expect(selectsFrom(database, "accounts").map((select) => select.text)).toEqual([
                'select "accounts"."id" as "c0", "accounts"."email" as "c1" from "accounts" order by "accounts"."id" asc',
            ]);
            expect(everyAccount.map((account) => account.id)).toEqual([1, 2, 3]);
            expect(found).toBe(everyAccount[2] as typeof found);
        });
    });
});

describe("an int8 key read as a string", () => {
    // 2 ** 53 + 1: a key no JavaScript number holds exactly.
    const LARGE_KEY = "9007199254740993";

    test("a bigint() key comes back as its digits, past the safe integers too, and a bigint of the same key meets the held row with no query", async () => {
        const database = bindDatabase().hold("ledgers", [{ id: LARGE_KEY, label: "large" }]);
        const repository = new LedgerRepository();

        await runInTestRequestScope(async () =>
        {
            const held = await repository.findOrFail(LARGE_KEY);

            expect(held.id).toBe(LARGE_KEY);
            expect(await repository.find(untypedKey<string>(9_007_199_254_740_993n))).toBe(held);
        });

        expect(selectsFrom(database, "ledgers")).toHaveLength(1);
    });

    test("a number of the same key meets a bigint() row held under its digits, with no query", async () => {
        const database = bindDatabase().hold("ledgers", [{ id: "5", label: "small" }]);
        const repository = new LedgerRepository();

        await runInTestRequestScope(async () =>
        {
            const held = await repository.findOrFail("5");

            expect(await repository.find(untypedKey<string>(5))).toBe(held);
        });

        expect(selectsFrom(database, "ledgers")).toHaveLength(1);
    });
});

describe("the .read and .write pins choose the side of the connection a read goes to", () => {
    type PinnedRead = readonly [string, (accountRows: AccountRowRepository) => Promise<unknown>, ConnectionSide];

    test.each<PinnedRead>([
        ["an unpinned find(), as the connection routes it", async (accountRows) => await accountRows.find(1), ConnectionSide.Read],
        [".read.find()", async (accountRows) => await accountRows.read.find(1), ConnectionSide.Read],
        [".write.find()", async (accountRows) => await accountRows.write.find(1), ConnectionSide.Write],
        [".write.findOrFail()", async (accountRows) => await accountRows.write.findOrFail(1), ConnectionSide.Write],
        [".write.findMany()", async (accountRows) => await accountRows.write.findMany([1, 2]), ConnectionSide.Write],
        [".write.all()", async (accountRows) => await accountRows.write.all(), ConnectionSide.Write],
        [".read.all()", async (accountRows) => await accountRows.read.all(), ConnectionSide.Read],
        [".write.query().get()", async (accountRows) => await accountRows.write.query().get(), ConnectionSide.Write],
        [".read.query().first()", async (accountRows) => await accountRows.read.query().first(), ConnectionSide.Read],
        [".write.query().count()", async (accountRows) => await accountRows.write.query().count(), ConnectionSide.Write],
        [".write.query().exists()", async (accountRows) => await accountRows.write.query().exists(), ConnectionSide.Write],
        [".write.query().paginate()", async (accountRows) => await accountRows.write.query().paginate({ size: 2 }), ConnectionSide.Write],
        [".write.query().chunk()", async (accountRows) => await accountRows.write.query().chunk(2, () => undefined), ConnectionSide.Write],
    ])("%s reads from the expected side, and only from it", async (_description, readThrough, expectedSide) => {
        const database = bindDatabase({ withReadReplica: true });

        await runInTestRequestScope(async () => await readThrough(new AccountRowRepository()));

        const sides = database.statements().map((statement) => statement.side);

        expect(sides.length).toBeGreaterThan(0);
        expect(new Set(sides)).toEqual(new Set([expectedSide]));
    });

    test("a repository's pinned views are built once, and a view's pinned view keeps what the view reads", async () => {
        const database = bindDatabase({ withReadReplica: true }).hold("posts", [{ id: 1, title: "Kept", deleted_at: null }]);
        const repository = new PostRepository();

        expect(repository.read).toBe(repository.read);
        expect(repository.write).toBe(repository.write);
        expect(repository.read).not.toBe(repository.write);

        await runInTestRequestScope(async () => await repository.withTrashed().write.all());

        const [retiredIncluded] = database.statements();

        expect(retiredIncluded?.side).toBe(ConnectionSide.Write);
        expect(retiredIncluded?.text).not.toContain('"deleted_at" is');
    });
});

describe("a table's row and an aggregate over the same row are separate mappings", () => {
    test("each repository hands back an object of its own for the row, and answers its own object from the identity map", async () => {
        const database = bindDatabase();
        const accountRows = new AccountRowRepository();
        const accountAggregates = new AccountRepository();

        await runInTestRequestScope(async () =>
        {
            const row = await accountRows.findOrFail(1);
            const root = await accountAggregates.findOrFail(1);

            expect(root).toBeInstanceOf(Account);
            expect(root).not.toBe(row as unknown as Account);
            expect(await accountRows.find(1)).toBe(row);
            expect(await accountAggregates.find(1)).toBe(root);
        });

        expect(selectsFrom(database, "accounts")).toHaveLength(2);
    });

    // Each refusal names the object by its own mapping: the root as its
    // class, the row as a row.
    test.each<[string, (accountRows: AccountRowRepository, accountAggregates: AccountRepository, row: object, root: Account) => void, string | null]>([
        ["the root staged through the table repository", (accountRows, _accountAggregates, _row, root) => accountRows.stage(root as never), "Account"],
        ["the root removed through the table repository", (accountRows, _accountAggregates, _row, root) => accountRows.remove(root as never), "Account"],
        ["the row staged through the aggregate repository", (_accountRows, accountAggregates, row) => accountAggregates.stage(row as Account), null],
        ["the row removed through the aggregate repository", (_accountRows, accountAggregates, row) => accountAggregates.remove(row as Account), null],
    ])("%s is refused with UntrackedRowError, since the request holds it through the other, named by its own mapping", async (_description, writeThroughTheOther, entityName) => {
        bindDatabase();
        const accountRows = new AccountRowRepository();
        const accountAggregates = new AccountRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const row = await accountRows.findOrFail(1);
            const root = await accountAggregates.findOrFail(1);

            return FailureCapture.thrown(() => writeThroughTheOther(accountRows, accountAggregates, row, root), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["tracked-elsewhere", "accounts", entityName]);
        expect(refusal.message).toContain(
            `The unit of work cannot take ${entityName === null ? "a row of table 'accounts'" : "an entity of class 'Account' (table 'accounts')"} ` +
            "through this repository: this request already holds the object through another repository of the same table"
        );
    });

    test.each(["stage", "remove", "hardDelete"] as const)("Regression: a row the table repository's make() made, given to the aggregate repository's %s(), is refused as tracked-elsewhere at the call, before its mapping reads it, and nothing is staged", async (verb) => {
        const database = bindDatabase();
        const accountRows = new AccountRowRepository();
        const accountAggregates = new AccountRepository();

        const outcome = await runInTestRequestScope(async () =>
        {
            const madeRow = accountRows.make({ email: "made@example.test" });
            const refusal = FailureCapture.thrown(() => accountAggregates[verb](madeRow as unknown as Account), UntrackedRowError);

            await database.engine.commit();

            return { refusal: refusal, statements: database.statements().length };
        });

        expect([outcome.refusal.reason, outcome.refusal.tableName, outcome.refusal.otherTableName, outcome.refusal.entityName])
            .toEqual(["tracked-elsewhere", "accounts", null, null]);
        expect(outcome.refusal.message).toContain("The unit of work cannot take a row of table 'accounts' through this repository");
        expect(outcome.statements).toBe(0);
    });
});

describe("refusals before a read hands out rows", () => {
    test.each<[string, (repository: AuditLineRepository) => unknown]>([
        ["all()", async (repository) => await repository.all()],
        ["find()", async (repository) => await repository.find(untypedKey<never>(1))],
        ["query()", (repository) => repository.query()],
    ])("a repository over a table that declares no primary key is refused at %s, naming the repository, the table and the fix, before any SQL", async (_description, useRepository) => {
        const database = bindDatabase();

        const refusal = await runInTestRequestScope(async () => await FailureCapture.rejection(async () => await useRepository(new AuditLineRepository()), RepositoryDefinitionError));

        expect(refusal.message).toContain("The repository 'AuditLineRepository' cannot work as declared");
        expect(refusal.message).toContain("the table 'audit_lines' declares no primary key");
        expect(refusal.message).toContain("Declare one with .primaryKey() on a column, or the table's primaryKey option for a composite key.");
        expect(database.statements()).toEqual([]);
    });

    test.each<[string, string, DatabaseRow, string]>([
        ["a one-column key", "accounts", { id: null, email: "PLANTED" }, "primary-key column 'id'"],
        ["one column of a composite key", "memberships", { team_id: 7, user_id: null, role: "PLANTED" }, "primary-key column 'userId'"],
        ["both columns of a composite key", "memberships", { team_id: null, user_id: null, role: "PLANTED" }, "primary-key columns 'teamId', 'userId'"],
    ])("a stored row with no value in %s is refused, inside a request scope and outside one, naming only the empty columns", async (_description, tableName, storedRow, namedColumns) => {
        const sentinels = new RedactionSentinels();
        const plantedCell = sentinels.plant("a stored row's other cell");
        const database = FakeOrmDatabase.bind().hold(tableName, [{ ...storedRow, ...(tableName === "accounts" ? { email: plantedCell } : { role: plantedCell }) }]);

        boundDatabases.push(database);

        const repository = tableName === "accounts" ? new AccountRowRepository() : new MembershipRepository();
        // Regression: outside a scope, where nothing is tracked, the row
        // was handed back with its key column empty, unrefused.
        const refusals = [
            await FailureCapture.rejection(async () => await repository.all(), RepositoryDefinitionError),
            await runInTestRequestScope(async () => await FailureCapture.rejection(async () => await repository.all(), RepositoryDefinitionError)),
        ];

        for (const refusal of refusals)
        {
            expect(refusal.message).toContain(`a row read from table '${tableName}' has no value in its ${namedColumns}, so the table in the database does not have the primary key its declaration names`);
            sentinels.assertAbsentFromError(refusal);
        }
    });
});
