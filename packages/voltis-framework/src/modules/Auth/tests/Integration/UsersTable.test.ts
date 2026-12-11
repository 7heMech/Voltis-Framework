import { afterEach, describe, expect, test } from "bun:test";
import { AuthSettings } from "#voltis/modules/Auth/AuthSettings";
import { UserIdType } from "#voltis/modules/Auth/Enums/UserIdType";
import { AuthTableMissingError } from "#voltis/modules/Auth/Errors/AuthTableMissingError";
import { AuthDatabaseSource } from "#voltis/modules/Auth/Internal/AuthDatabaseSource";
import { ConfiguredAuth } from "#voltis/modules/Auth/Internal/ConfiguredAuth";
import type { UsersTable } from "#voltis/modules/Auth/Internal/UsersTable";
import type { LockedUserRow } from "#voltis/modules/Auth/Types/LockedUserRow";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { authConfig } from "#voltis/modules/Testing/Internal/Auth/AuthFixtureDefaults";
import { AuthTableCatalogue } from "#voltis/modules/Testing/Internal/Auth/AuthTableCatalogue";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import type { TestUsersTableForm } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { FakeDatabase } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import { FakeSearchPathCatalogue } from "#voltis/modules/Testing/Internal/Database/FakeSearchPathCatalogue";
import type { FakeCatalogueRelation } from "#voltis/modules/Testing/Internal/Database/FakeSearchPathCatalogue";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * `UsersTable`, the one class that holds a statement against the app's
 * users table. A statement there decides who signs in, so this file
 * pins every one by the text it sends: every value bound and every
 * identifier quoted, the password hash read only with a user's
 * credentials, a retired user left out of every read, and an id the key
 * could never hold never sent. It also pins `lockRow()`, under which
 * every change to a user's links and codes is made, and
 * `tableInspector()`, which reads whether auth's tables are installed.
 *
 * The table is built as `Auth.configure()` builds it, through
 * `ConfiguredAuth`, which checks it as a boot does, over the fake
 * database the wiring binds, or over a fake whose catalogue a case
 * states for the inspector.
 */

/** Every column of the test table but the hash, as a read that hands a row on projects them. */
const ROW_PROJECTION = "\"users\".\"id\" as \"c0\", \"users\".\"email\" as \"c1\", \"users\".\"email_verified_at\" as \"c2\", " +
    "\"users\".\"sessions_invalidated_stamp\" as \"c3\", \"users\".\"first_name\" as \"c4\", \"users\".\"last_name\" as \"c5\", " +
    "\"users\".\"created_at\" as \"c6\", \"users\".\"updated_at\" as \"c7\"";

/** What a sign-in reads: the id, the hash and the stamp, and nothing else. */
const CREDENTIALS_PROJECTION = "\"users\".\"id\" as \"c0\", \"users\".\"password_hash\" as \"c1\", \"users\".\"sessions_invalidated_stamp\" as \"c2\"";

/** The text that leaves a retired user out of a statement on a table with soft deletes. */
const LIVE_ROWS_ONLY = "\"users\".\"deleted_at\" is null";

/** The names of the three tables of links and codes, as the defaults give them. */
const TABLE_NAMES = AuthSettings.fromConfig(authConfig).tableNames;

/** The fakes a case built for the inspector, released after each case. */
const catalogueDatabases: FakeDatabase[] = [];

// Registered before the wiring's isolation, so these are released while
// the logger their shutdown writes to is still bound.
afterEach(async () =>
{
    for (const catalogueDatabase of catalogueDatabases.splice(0))
    {
        await catalogueDatabase.release();
    }
});

AuthTestWiring.installIsolation();

/** `form` as the users table, configured as `Auth.configure()` configures it, its statements run over `container`'s database. */
function usersTableOver(container: ServiceContainer, form: TestUsersTableForm): UsersTable
{
    const configuredAuth = new ConfiguredAuth(
        new AuthDatabaseSource(container),
        form === TestUsersTable.uuid ? UserIdType.Uuid : UserIdType.Bigint
    );

    configuredAuth.configure({ users: form });

    return configuredAuth.usersTable("the users table's own test");
}

/** A wiring whose fake holds Ada, with a hash, and the users table of `form` over it. */
async function usersTableWithAda(form: TestUsersTableForm = TestUsersTable.bigint): Promise<{ readonly wiring: AuthTestWiring; readonly usersTable: UsersTable }>
{
    const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow({ passwordHash: "$argon2id$held-hash" })] });

    return { wiring: wiring, usersTable: usersTableOver(wiring.container, form) };
}

/** The one statement sent so far. Fails loud when there was none, or more than one. */
function onlyStatement(wiring: AuthTestWiring): { readonly text: string; readonly parameters: readonly unknown[] }
{
    const sentStatements = wiring.database.statements();
    const [onlySent] = sentStatements;

    if (onlySent === undefined || sentStatements.length !== 1)
    {
        throw new Error(`Expected one statement, and ${String(sentStatements.length)} were sent.`);
    }

    return onlySent;
}

/** That no text value a statement was bound to appears in its text: every value went as a parameter. */
function expectEveryValueBound(wiring: AuthTestWiring): void
{
    for (const statement of wiring.database.statements())
    {
        for (const parameter of statement.parameters)
        {
            if (typeof parameter === "string" && parameter.length > 2)
            {
                expect(statement.text).not.toContain(parameter);
            }
        }
    }
}

/** The users table of `form` over a fake database whose catalogue holds `relations`, for its inspector. */
function usersTableOverCatalogue(form: TestUsersTableForm, relations: readonly FakeCatalogueRelation[]): UsersTable
{
    // The fake's manager logs its shutdown when it is released.
    ensureTestLoggerBootstrapped();

    const catalogue = new FakeSearchPathCatalogue(relations);
    const catalogueDatabase = FakeDatabase.create();

    catalogueDatabases.push(catalogueDatabase);
    catalogueDatabase.answerUnmatchedStatementsWith((statement) => catalogue.answer(statement));

    return usersTableOver(catalogueDatabase.container, form);
}

describe("UsersTable — the reads that hand a user on", () =>
{
    test("findById() reads every column but the hash, by the key bound as a parameter, on the write side", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda();

        await usersTable.findById(1 as SessionUserId);

        expect(onlyStatement(wiring).text).toBe(`select ${ROW_PROJECTION} from "users" where "users"."id" = $1 limit $2`);
        expect(onlyStatement(wiring).parameters).toEqual([1, 1]);
        expect(wiring.database.statements()[0]?.side).toBe("write");
    });

    test("findByEmail() reads every column but the hash, by the address bound as a parameter", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda();

        await usersTable.findByEmail("ada@example.test");

        expect(onlyStatement(wiring).text).toBe(`select ${ROW_PROJECTION} from "users" where "users"."email" = $1 limit $2`);
        expect(onlyStatement(wiring).parameters).toEqual(["ada@example.test", 1]);
    });

    test("findByIdStatementText(), which an error names, holds a placeholder where the id goes, and runs nothing", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda();

        expect(await usersTable.findByIdStatementText()).toBe(`select ${ROW_PROJECTION} from "users" where "users"."id" = $1`);
        expect(wiring.database.statements()).toEqual([]);
    });

    test("on a table with soft deletes, every read that hands a user on leaves a retired row out", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda(TestUsersTable.withSoftDeletes);

        await usersTable.findById(1 as SessionUserId);
        await usersTable.findByEmail("ada@example.test");
        await usersTable.credentialsById(1 as SessionUserId);
        await usersTable.credentialsByEmail("ada@example.test");
        await usersTable.stampsOfLiveUsers([1 as SessionUserId]);

        expect(wiring.database.statementTexts()).toHaveLength(5);
        expect(wiring.database.statementTexts().every((statementText) => statementText.includes(LIVE_ROWS_ONLY))).toBe(true);
        expect(await usersTable.findByIdStatementText()).toContain(` and ${LIVE_ROWS_ONLY}`);
    });

    test("a statement on a users table the database does not have is AuthTableMissingError, naming the table; any other failure goes on as it was", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda();
        const otherFailure = new QueryExecutionError("canceling statement due to statement timeout", { sqlState: "57014", sql: "select", parameterCount: 2 });

        wiring.database.failNextStatementContaining("from \"users\"", new QueryExecutionError(
            "relation \"users\" does not exist",
            { sqlState: "42P01", sql: "select", parameterCount: 2 }
        ));

        const missing = await FailureCapture.rejection(async () => await usersTable.findById(1 as SessionUserId), AuthTableMissingError);

        wiring.database.failNextStatementContaining("from \"users\"", otherFailure);

        expect(missing.tableName).toBe("users");
        expect(missing.cause).toBeInstanceOf(QueryExecutionError);
        expect(await FailureCapture.rejection(async () => await usersTable.findById(1 as SessionUserId))).toBe(otherFailure);
    });
});

describe("UsersTable — the reads that carry the hash, and the ones that only ask", () =>
{
    test("credentialsByEmail() and credentialsById() read the id, the hash and the stamp, and nothing of the app's", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda();

        const byEmail = await usersTable.credentialsByEmail("ada@example.test");
        const byId = await usersTable.credentialsById(1 as SessionUserId);

        expect(wiring.database.statementTexts()).toEqual([
            `select ${CREDENTIALS_PROJECTION} from "users" where "users"."email" = $1 limit $2`,
            `select ${CREDENTIALS_PROJECTION} from "users" where "users"."id" = $1 limit $2`,
        ]);
        expect(byEmail).toEqual({ id: 1, passwordHash: "$argon2id$held-hash", sessionsInvalidatedStamp: TestUsersTable.STORED_STAMP });
        expect(byId).toEqual(byEmail);
    });

    test("hasRowWithEmail() asks whether a row holds the address, and on a table with soft deletes counts retired rows too", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda(TestUsersTable.withSoftDeletes);

        expect(await usersTable.hasRowWithEmail("ada@example.test")).toBe(true);
        expect(onlyStatement(wiring).text).toStartWith("select exists (select ");
        expect(onlyStatement(wiring).text).toEndWith(" from \"users\" where \"users\".\"email\" = $1) as \"c0\"");
        expect(onlyStatement(wiring).text).not.toContain(LIVE_ROWS_ONLY);
    });

    test("isEmailHeldByAnotherUser() asks about every row but the user's own, retired ones included", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda(TestUsersTable.withSoftDeletes);

        await usersTable.isEmailHeldByAnotherUser(1 as SessionUserId, "ada@example.test");

        expect(onlyStatement(wiring).text).toEndWith(" where \"users\".\"email\" = $1 and \"users\".\"id\" <> $2) as \"c0\"");
        expect(onlyStatement(wiring).parameters).toEqual(["ada@example.test", 1]);
    });

    test("stampsOfLiveUsers() reads every user's stamp in one statement, each id once, leaving out ids the key could never hold", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda();

        const stamps = await usersTable.stampsOfLiveUsers([1, 1, "not-an-id", 2] as unknown as SessionUserId[]);

        expect(onlyStatement(wiring).text).toBe(
            "select \"users\".\"id\" as \"c0\", \"users\".\"sessions_invalidated_stamp\" as \"c1\" from \"users\" where \"users\".\"id\" = any($1)"
        );
        expect(onlyStatement(wiring).parameters).toEqual([[1, 2]]);
        expect([...stamps.entries()]).toEqual([["1", TestUsersTable.STORED_STAMP]]);
    });

    test("stampsOfLiveUsers() given no id the key could hold sends no statement, and answers an empty map", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda();

        expect((await usersTable.stampsOfLiveUsers(["not-an-id", null] as unknown as SessionUserId[])).size).toBe(0);
        expect(wiring.database.statements()).toEqual([]);
    });

    test("isReadableId() takes each spelling the key column reads, and refuses one step outside its domain", async () =>
    {
        const { usersTable } = await usersTableWithAda();
        const { usersTable: uuidUsersTable } = await usersTableWithAda(TestUsersTable.uuid);

        expect([1, "1", "9223372036854775807", -9_223_372_036_854_775_808n].map((key) => usersTable.isReadableId(key))).toEqual([true, true, true, true]);
        expect(["9223372036854775808", 1.5, "1e3", null].map((key) => usersTable.isReadableId(key))).toEqual([false, false, false, false]);
        expect(["0197A77E-1000-7000-8000-00000000ADA1", "0197a77e-1000-7000-8000-00000000ada"].map((key) => uuidUsersTable.isReadableId(key))).toEqual([true, false]);
    });
});

describe("UsersTable — the writes", () =>
{
    test("insert() binds every value, leaves the stamp to the database, skips a clash on the address and returns every column but the hash", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda();

        await usersTable.insert({ email: "grace@example.test", firstName: "Grace", passwordHash: "$argon2id$grace", emailVerifiedAt: null });

        expect(onlyStatement(wiring).text).toBe(
            "insert into \"users\" (\"email\", \"first_name\", \"password_hash\", \"email_verified_at\", \"created_at\", \"updated_at\") " +
            "values ($1, $2, $3, $4, $5, $6) on conflict (\"email\") do nothing returning " + ROW_PROJECTION
        );
        expect(onlyStatement(wiring).parameters.slice(0, 4)).toEqual(["grace@example.test", "Grace", "$argon2id$grace", null]);
        expectEveryValueBound(wiring);
    });

    test("insert() answers null when the database skipped the row", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda();

        wiring.database.answerNoRowsToNextStatementContaining("insert into \"users\"");

        expect(await usersTable.insert({ email: "grace@example.test", firstName: "Grace", passwordHash: null, emailVerifiedAt: null })).toBeNull();
    });

    test("changePasswordHash() writes only while the row holds the hash that was verified, and makes a new stamp in the database, never in the app", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda(TestUsersTable.withSoftDeletes);

        await usersTable.changePasswordHash(1 as SessionUserId, "$argon2id$held-hash", "$argon2id$new-hash", true);

        expect(onlyStatement(wiring).text).toBe(
            "update \"users\" set \"password_hash\" = $1, \"sessions_invalidated_stamp\" = gen_random_uuid()::text, \"updated_at\" = $2 " +
            `where "users"."id" = $3 and "users"."password_hash" = $4 and ${LIVE_ROWS_ONLY} returning "users"."sessions_invalidated_stamp" as "c0"`
        );
        expect(onlyStatement(wiring).parameters[0]).toBe("$argon2id$new-hash");
        expect(onlyStatement(wiring).parameters[3]).toBe("$argon2id$held-hash");
    });

    test("changePasswordHash() answers null when no row was changed: the password changed since it was verified, or the user is gone", async () =>
    {
        const { usersTable } = await usersTableWithAda();

        // The fake's UPDATE hands back no row, as Postgres does when the guard matches none.
        expect(await usersTable.changePasswordHash(1 as SessionUserId, "$argon2id$stale-hash", "$argon2id$new-hash", false)).toBeNull();
    });

    test("changePasswordHash() that keeps the user's other sessions leaves the stamp as it is", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda();

        await usersTable.changePasswordHash(1 as SessionUserId, "$argon2id$held-hash", "$argon2id$new-hash", false);

        expect(onlyStatement(wiring).text).not.toContain("sessions_invalidated_stamp\" =");
    });
});

describe("UsersTable.lockRow() — a change to a user's links and codes is made under a lock on their row", () =>
{
    test("it runs the work in a transaction of its own that first reads the row for update, asking whether there is a password rather than reading the hash", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda();
        const lockedRows: (LockedUserRow | null)[] = [];

        await usersTable.lockRow(1, async (lockedUser) =>
        {
            lockedRows.push(lockedUser);
        });

        expect(wiring.database.statementTexts()).toEqual([
            "begin",
            "select \"users\".\"id\" as \"c0\", \"users\".\"email\" as \"c1\", \"users\".\"email_verified_at\" as \"c2\", " +
                "\"users\".\"sessions_invalidated_stamp\" as \"c3\", \"users\".\"password_hash\" is not null as \"c4\" " +
                "from \"users\" where \"users\".\"id\" = $1 limit $2 for update",
            "commit",
        ]);
        expect(lockedRows).toEqual([{
            id: 1,
            emailAddress: "ada@example.test",
            emailVerifiedAt: TestUsersTable.STORED_AT,
            hasPassword: true,
            sessionsInvalidatedStamp: TestUsersTable.STORED_STAMP,
        }]);
    });

    test("an id the key could never hold hands the work null, inside the transaction it still opens, and the row is never read", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda();
        const lockedRows: (LockedUserRow | null)[] = [];

        await usersTable.lockRow("not-an-id", async (lockedUser) =>
        {
            lockedRows.push(lockedUser);
        });

        expect(lockedRows).toEqual([null]);
        expect(wiring.database.statementTexts()).toEqual(["begin", "commit"]);
    });

    test("on a table with soft deletes, the locked read leaves a retired row out, and the work is handed null when no live row is found", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda(TestUsersTable.withSoftDeletes);
        const lockedRows: (LockedUserRow | null)[] = [];

        wiring.database.answerNoRowsToNextStatementContaining(LIVE_ROWS_ONLY);

        await usersTable.lockRow(1, async (lockedUser) =>
        {
            lockedRows.push(lockedUser);
        });

        expect(wiring.database.statementTexts()[1]).toContain(`where "users"."id" = $1 and ${LIVE_ROWS_ONLY} limit $2 for update`);
        expect(lockedRows).toEqual([null]);
    });

    test("it answers what the work returned, and a failure in the work rolls the transaction back and is thrown", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda();
        const workFailure = new Error("the work failed under the lock");

        expect(await usersTable.lockRow(1, async (lockedUser) => lockedUser?.emailAddress)).toBe("ada@example.test");
        expect(await FailureCapture.rejection(async () => await usersTable.lockRow(1, async () =>
        {
            throw workFailure;
        }))).toBe(workFailure);
        expect(wiring.database.statementTexts().at(-1)).toBe("rollback");
    });

    test("markEmailVerified() under the lock marks only an address not yet verified, and answers whether the row changed", async () =>
    {
        const { wiring, usersTable } = await usersTableWithAda();

        const markedFirst = await usersTable.lockRow(1, async (lockedUser) => lockedUser === null ? null : await usersTable.markEmailVerified(lockedUser));

        wiring.database.answerNoRowsToNextStatementContaining("update \"users\" set \"email_verified_at\"");

        const markedAgain = await usersTable.lockRow(1, async (lockedUser) => lockedUser === null ? null : await usersTable.markEmailVerified(lockedUser));

        expect(wiring.database.statementTexts()[2]).toBe(
            "update \"users\" set \"email_verified_at\" = $1, \"updated_at\" = $2 where \"users\".\"id\" = $3 and \"users\".\"email_verified_at\" is null"
        );
        expect([markedFirst, markedAgain]).toEqual([true, false]);
    });
});

describe("UsersTable.tableInspector() — whether auth's tables are installed", () =>
{
    test("in a database with none of them, each of the four tables reads as absent, in the order the install creates them", async () =>
    {
        const usersTable = usersTableOverCatalogue(TestUsersTable.bigint, []);

        const tableStates = await (await usersTable.tableInspector(TABLE_NAMES)).inspect();

        expect(tableStates.map((tableState) => [tableState.tableKey, tableState.tableName, tableState.inspection.state])).toEqual([
            ["users", "users", "absent"],
            ["resetTokens", TABLE_NAMES.resetTokens, "absent"],
            ["magicLinks", TABLE_NAMES.magicLinks, "absent"],
            ["verificationCodes", TABLE_NAMES.verificationCodes, "absent"],
        ]);
    });

    test("with each installed as the install creates it, each reads as installed, and the users table lacks the app's own columns, named", async () =>
    {
        const usersTable = usersTableOverCatalogue(TestUsersTable.bigint, AuthTableCatalogue.authTables(TestUsersTable.bigint));
        const tableInspector = await usersTable.tableInspector(TABLE_NAMES);

        const tableStates = await tableInspector.inspect();
        const usersInspection = tableStates[0]?.inspection;

        expect(tableStates.map((tableState) => tableState.inspection.state)).toEqual(["installed", "installed", "installed", "installed"]);
        expect(usersInspection?.state === "installed" ? tableInspector.declaredColumnsNotIn(usersInspection) : null).toEqual(["first_name", "last_name"]);
    });

    test("a users table lacking one of the framework's columns reads as mismatched, naming the column", async () =>
    {
        const relations = AuthTableCatalogue.authTables(TestUsersTable.bigint).map((relation) => relation.tableName === "users"
            ? { ...relation, columns: relation.columns.filter((column) => column.name !== "sessions_invalidated_stamp") }
            : relation);
        const usersTable = usersTableOverCatalogue(TestUsersTable.bigint, relations);

        const usersState = await (await usersTable.tableInspector(TABLE_NAMES)).inspectTable("users");

        expect(usersState.inspection.state).toBe("mismatched");
        expect(usersState.inspection.state === "mismatched" ? usersState.inspection.missingColumns : null).toEqual(["sessions_invalidated_stamp"]);
    });

    test("a users table whose key is of another type than its declaration gives it reads as mismatched, saying so", async () =>
    {
        const usersTable = usersTableOverCatalogue(TestUsersTable.bigint, AuthTableCatalogue.authTables(TestUsersTable.uuid));

        const usersState = await (await usersTable.tableInspector(TABLE_NAMES)).inspectTable("users");

        expect(usersState.inspection.state).toBe("mismatched");
        expect(usersState.columnTypeProblem).toBe("its id column has the type 'uuid', where the table's declaration gives it 'bigint'");
    });

    test("a table of links whose user_id is of another type than the users table's key reads as mismatched, saying so", async () =>
    {
        const relations = AuthTableCatalogue.authTables(TestUsersTable.bigint).map((relation) => relation.tableName === TABLE_NAMES.magicLinks
            ? { ...relation, columns: relation.columns.map((column) => column.name === "user_id" ? { ...column, type: "uuid" } : column) }
            : relation);
        const usersTable = usersTableOverCatalogue(TestUsersTable.bigint, relations);

        const magicLinksState = await (await usersTable.tableInspector(TABLE_NAMES)).inspectTable("magicLinks");

        expect(magicLinksState.inspection.state).toBe("mismatched");
        expect(magicLinksState.columnTypeProblem).toBe("its user_id column has the type 'uuid', where the users table's key is 'bigint'");
    });

    test("a name that reaches a view, not a table, reads as not a table", async () =>
    {
        const relations = AuthTableCatalogue.authTables(TestUsersTable.bigint).map((relation) => relation.tableName === TABLE_NAMES.resetTokens
            ? { ...relation, relationKind: "v" }
            : relation);
        const usersTable = usersTableOverCatalogue(TestUsersTable.bigint, relations);

        const resetTokensState = await (await usersTable.tableInspector(TABLE_NAMES)).inspectTable("resetTokens");

        expect(resetTokensState.inspection.state).toBe("not-a-table");
    });
});
