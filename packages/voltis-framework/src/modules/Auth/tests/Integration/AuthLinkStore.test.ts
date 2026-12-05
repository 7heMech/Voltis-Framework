import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { AuthLinkKind } from "@voltis/modules/Auth/Enums/AuthLinkKind";
import { UserIdType } from "@voltis/modules/Auth/Enums/UserIdType";
import { AuthTableMissingError } from "@voltis/modules/Auth/Errors/AuthTableMissingError";
import { AuthDatabaseSource } from "@voltis/modules/Auth/Internal/AuthDatabaseSource";
import { ConfiguredAuth } from "@voltis/modules/Auth/Internal/ConfiguredAuth";
import type { UsersTable } from "@voltis/modules/Auth/Internal/UsersTable";
import { AuthLinkStore } from "@voltis/modules/Auth/Links/AuthLinkStore";
import { MagicLinks } from "@voltis/modules/Auth/MagicLinks";
import { Passwords } from "@voltis/modules/Auth/Passwords";
import type { IssuedLink } from "@voltis/modules/Auth/Types/IssuedLink";
import type { LockedUserRow } from "@voltis/modules/Auth/Types/LockedUserRow";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthModuleBoot } from "@voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import type { FakeOrmStatement } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";

/**
 * The store of the two tables of mailed links, the reset links and the
 * magic links, driven through its own methods over the fake database,
 * with the user's row locked through the users table as every caller
 * locks it.
 *
 * What makes a link safe is in the statements this store sends: a link
 * is made only outside the gap, replaces the user's earlier links of its
 * kind, is stored as a hash, expires by the database's clock, and is
 * used by one `DELETE … RETURNING` that names its hash, its expiry, its
 * user and the address it was mailed to. The fake changes nothing a
 * DELETE sends, so each of those is pinned by the statement's text and
 * the values bound into it, and what the store does with the answer the
 * database gives. The live tier shows what Postgres makes of the same
 * statements.
 */

const TABLE_NAMES = { resetTokens: "reset_tokens", magicLinks: "magic_login_links" } as const;

/** How long a reset link lasts and how long the user waits for another, as the module's defaults have them. */
const LIFETIME_MS = 10 * 60 * 1000;
const RESEND_AFTER_MS = 2 * 60 * 1000;

/** A token hash a request could bring, as the store is given one. */
const TOKEN_HASH = createHash("sha512").update("QEwKd6HsWsy5E5SknoXGWeHtmgcFyr5lbnexVTyz9jI", "utf8").digest("hex");

const UUID_USER_ID = "0b9c5d42-3e1f-4a6b-8c7d-9e0f1a2b3c4d";

/** What a case drives: the store over the wiring's fake database, and the users table it locks a user through. */
type LinkStoreFixture = {
    readonly wiring: AuthTestWiring;
    readonly store: AuthLinkStore;
    readonly usersTable: UsersTable;
};

/**
 * A link store over the wiring's fake database, which holds one user,
 * Ada: id 1 unless `heldUser` says otherwise. The store is built as the
 * Auth module builds its own, over the app's configured users table.
 */
async function linkStoreFor(
    heldUser: Parameters<typeof TestUsersTable.heldRow>[0] = {},
    userIdType: UserIdType = UserIdType.Bigint
): Promise<LinkStoreFixture>
{
    const sessionOptions: AuthTestWiringOptions = userIdType === UserIdType.Uuid ? { sessions: { session: { userIdType: UserIdType.Uuid } } } : {};
    const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow(heldUser)], ...sessionOptions });
    const configuredAuth = new ConfiguredAuth(new AuthDatabaseSource(wiring.container), userIdType);

    configuredAuth.configure({ users: TestUsersTable.forAuthConfigure(TestUsersTable.withKey(userIdType)) });

    return {
        wiring: wiring,
        store: new AuthLinkStore(configuredAuth, TABLE_NAMES, userIdType),
        usersTable: configuredAuth.usersTable("The link store's suite"),
    };
}

/** `lockedUser`, which a case holds a row for; fails loud when the lock found none. */
function requireLockedUser(lockedUser: LockedUserRow | null): LockedUserRow
{
    if (lockedUser === null)
    {
        throw new Error("The users table found no row to lock, so the case's held user is missing.");
    }

    return lockedUser;
}

/** Makes a link of `kind` for the user `userId`, under the lock on their row, as the mail sender does. */
async function issueUnderLock(fixture: LinkStoreFixture, kind: AuthLinkKind, userId: unknown = 1): Promise<IssuedLink>
{
    return await fixture.usersTable.lockRow(userId, async (lockedUser) =>
        await fixture.store.issue(requireLockedUser(lockedUser), kind, LIFETIME_MS, RESEND_AFTER_MS)
    );
}

/** Uses a link of `kind` with `tokenHash` for the user `userId`, under the lock on their row, as a reset does. */
async function useUnderLock(fixture: LinkStoreFixture, kind: AuthLinkKind, tokenHash: string, userId: unknown = 1): Promise<boolean>
{
    return await fixture.usersTable.lockRow(userId, async (lockedUser) =>
        await fixture.store.use(requireLockedUser(lockedUser), kind, tokenHash)
    );
}

/** The statements that name `tableName`, in the order they were sent. */
function statementsNaming(fixture: LinkStoreFixture, tableName: string): readonly FakeOrmStatement[]
{
    return fixture.wiring.database.statements().filter((statement) => statement.text.includes(`"${tableName}"`));
}

/** The one statement that begins with `leadingText`; fails naming how many did otherwise. */
function onlyStatementBeginning(fixture: LinkStoreFixture, leadingText: string): FakeOrmStatement
{
    const matching = fixture.wiring.database.statements().filter((statement) => statement.text.startsWith(leadingText));
    const [onlyMatch] = matching;

    if (onlyMatch === undefined || matching.length !== 1)
    {
        throw new Error(`Expected one statement beginning '${leadingText}', and ${String(matching.length)} were sent.`);
    }

    return onlyMatch;
}

/** The value bound to the placeholder that follows `conditionText` in `statement`; fails loud when there is none. */
function boundValueAfter(statement: FakeOrmStatement, conditionText: string): unknown
{
    const placeholderIndex = statement.text.indexOf(`${conditionText} $`);

    if (placeholderIndex === -1)
    {
        throw new Error(`The statement holds no condition '${conditionText} $n': ${statement.text}`);
    }

    const placeholderNumber = Number(/^\$(\d+)/.exec(statement.text.slice(placeholderIndex + conditionText.length + 1))?.[1]);

    return statement.parameters[placeholderNumber - 1];
}

/** The error Postgres gives a statement that names a table it does not have. */
function undefinedTableFailure(tableName: string): QueryExecutionError
{
    return new QueryExecutionError(`relation "${tableName}" does not exist`, { sqlState: "42P01", sql: "the statement", parameterCount: 0 });
}

AuthTestWiring.installIsolation();

describe("AuthLinkStore.issue() — making a link under the lock on the user's row", () =>
{
    test("judges the gap by the database's clock, against the resend setting it is given, before it makes anything", async () =>
    {
        const fixture = await linkStoreFor();

        await issueUnderLock(fixture, AuthLinkKind.PasswordReset);

        const gapCheck = onlyStatementBeginning(fixture, 'select exists (select "reset_tokens"');

        expect(gapCheck.text).toContain('"reset_tokens"."created_at" > (now() - $2::interval)');
        expect(gapCheck.parameters).toEqual([1, "PT120S"]);
        expect(fixture.wiring.database.statements().indexOf(gapCheck))
            .toBeLessThan(fixture.wiring.database.statements().findIndex((statement) => statement.text.startsWith("insert into")));
    });

    test("inside the gap it makes nothing, so asking again cannot replace the link the user was just sent", async () =>
    {
        const fixture = await linkStoreFor();

        fixture.wiring.database.hold(TABLE_NAMES.resetTokens, [{ id: "a-link-made-a-minute-ago", user_id: 1 }]);

        const issued = await issueUnderLock(fixture, AuthLinkKind.PasswordReset);

        expect(issued).toEqual({ outcome: "too-soon" });
        expect(fixture.wiring.database.writeStatements()).toEqual([]);
    });

    test("deletes the user's earlier links of its kind before it inserts the new one, so a link older than a newer one no longer works", async () =>
    {
        const fixture = await linkStoreFor();

        await issueUnderLock(fixture, AuthLinkKind.PasswordReset);

        expect(fixture.wiring.database.writeStatements().map((statementText) => statementText.split(" values ")[0])).toEqual([
            'delete from "reset_tokens" where "reset_tokens"."user_id" = $1',
            'insert into "reset_tokens" ("id", "user_id", "email", "token_hash", "expires_at")',
        ]);
        expect(onlyStatementBeginning(fixture, 'delete from "reset_tokens"').parameters).toEqual([1]);
    });

    test.each([
        ["a reset link leaves the magic links alone", AuthLinkKind.PasswordReset, TABLE_NAMES.magicLinks],
        ["a magic link leaves the reset links alone", AuthLinkKind.MagicLink, TABLE_NAMES.resetTokens],
    ])("making %s, so one kind of link never replaces the other", async (_description, kind, otherTableName) =>
    {
        const fixture = await linkStoreFor();

        await issueUnderLock(fixture, kind);

        expect(statementsNaming(fixture, otherTableName)).toEqual([]);
    });

    test("stores the SHA-512 of the token it hands back, and never the token itself", async () =>
    {
        const fixture = await linkStoreFor();

        const issued = await issueUnderLock(fixture, AuthLinkKind.PasswordReset);

        if (issued.outcome !== "issued")
        {
            throw new Error(`Expected a link to be made, and the store answered '${issued.outcome}'.`);
        }

        const insert = onlyStatementBeginning(fixture, 'insert into "reset_tokens"');

        expect(insert.parameters).toContain(createHash("sha512").update(issued.token, "utf8").digest("hex"));
        expect(insert.parameters.some((parameter) => String(parameter).includes(issued.token))).toBe(false);
    });

    test("binds the link to the address the locked user has now, so it stops working once the account moves away from it", async () =>
    {
        const fixture = await linkStoreFor({ email: "ada@new.example.test" });

        await issueUnderLock(fixture, AuthLinkKind.PasswordReset);

        const insert = onlyStatementBeginning(fixture, 'insert into "reset_tokens"');

        expect(insert.parameters[2]).toBe("ada@new.example.test");
    });

    test("computes the expiry in the statement from the database's clock, and binds no time of the app's own", async () =>
    {
        const fixture = await linkStoreFor();

        await issueUnderLock(fixture, AuthLinkKind.PasswordReset);

        const insert = onlyStatementBeginning(fixture, 'insert into "reset_tokens"');

        expect(insert.text).toContain("now() + $5::interval");
        expect(insert.parameters[4]).toBe("PT600S");
        expect(insert.parameters.some((parameter) => parameter instanceof Instant || parameter instanceof Date)).toBe(false);
    });

    test("hands back the id of the row it inserted, so a link whose email could not be sent is deleted by it", async () =>
    {
        const fixture = await linkStoreFor();

        const issued = await issueUnderLock(fixture, AuthLinkKind.MagicLink);

        expect(issued).toMatchObject({ outcome: "issued", linkId: onlyStatementBeginning(fixture, 'insert into "magic_login_links"').parameters[0] });
    });

    test("binds a uuid key as the link's user id, for a users table keyed by uuid", async () =>
    {
        const fixture = await linkStoreFor({ id: UUID_USER_ID }, UserIdType.Uuid);

        await issueUnderLock(fixture, AuthLinkKind.PasswordReset, UUID_USER_ID);

        expect(onlyStatementBeginning(fixture, 'insert into "reset_tokens"').parameters[1]).toBe(UUID_USER_ID);
        expect(onlyStatementBeginning(fixture, 'delete from "reset_tokens"').parameters).toEqual([UUID_USER_ID]);
    });
});

describe("AuthLinkStore.use() — one DELETE … RETURNING that finds and uses up the link", () =>
{
    test("uses a link with one statement that deletes the row and returns it, so two requests with one token cannot both use it", async () =>
    {
        const fixture = await linkStoreFor();

        await useUnderLock(fixture, AuthLinkKind.PasswordReset, TOKEN_HASH);

        const linkStatements = statementsNaming(fixture, TABLE_NAMES.resetTokens);

        expect(linkStatements).toHaveLength(1);
        expect(linkStatements[0]?.text).toStartWith('delete from "reset_tokens" where ');
        expect(linkStatements[0]?.text).toContain(' returning "reset_tokens"."id"');
    });

    test.each([
        ["has the hash of the token the request brought", '"reset_tokens"."token_hash" =', TOKEN_HASH],
        ["belongs to the user whose row is locked", '"reset_tokens"."user_id" =', 1],
        ["was mailed to the address the account has now, not one it has moved away from", '"reset_tokens"."email" =', "ada@new.example.test"],
    ])("only a link that %s is used", async (_description, conditionText, expectedBoundValue) =>
    {
        const fixture = await linkStoreFor({ email: "ada@new.example.test" });

        await useUnderLock(fixture, AuthLinkKind.PasswordReset, TOKEN_HASH);

        expect(boundValueAfter(onlyStatementBeginning(fixture, 'delete from "reset_tokens"'), conditionText)).toEqual(expectedBoundValue);
    });

    test("only a link that has not expired by the database's clock is used", async () =>
    {
        const fixture = await linkStoreFor();

        await useUnderLock(fixture, AuthLinkKind.PasswordReset, TOKEN_HASH);

        expect(onlyStatementBeginning(fixture, 'delete from "reset_tokens"').text).toContain('"reset_tokens"."expires_at" > now()');
    });

    test("answers that a link was used when the DELETE returned its row", async () =>
    {
        const fixture = await linkStoreFor();

        fixture.wiring.database.reshapeAnswerToNextStatementContaining('delete from "reset_tokens"', () => ({
            rows: [{ c0: "the-link-row" }],
            affectedCount: 1,
            columnNames: ["c0"],
        }));

        expect(await useUnderLock(fixture, AuthLinkKind.PasswordReset, TOKEN_HASH)).toBe(true);
    });

    test("answers that no link was used when the DELETE returned nothing, as for a link already used by another request", async () =>
    {
        const fixture = await linkStoreFor();

        expect(await useUnderLock(fixture, AuthLinkKind.PasswordReset, TOKEN_HASH)).toBe(false);
    });

    test("a magic link's token is looked for among the magic links alone, so a reset link's token never signs anyone in", async () =>
    {
        const fixture = await linkStoreFor();

        await useUnderLock(fixture, AuthLinkKind.MagicLink, TOKEN_HASH);

        expect(statementsNaming(fixture, TABLE_NAMES.resetTokens)).toEqual([]);
        expect(statementsNaming(fixture, TABLE_NAMES.magicLinks).map((statement) => statement.text.split(" where ")[0]))
            .toEqual(['delete from "magic_login_links"']);
    });
});

describe("AuthLinkStore.findUserIdOfUsableLink() — whose row to lock before a link is used", () =>
{
    test("finds the user of a link by its token's hash, among the links that have not expired by the database's clock", async () =>
    {
        const fixture = await linkStoreFor();

        fixture.wiring.database.hold(TABLE_NAMES.resetTokens, [{ id: "a-link", user_id: 1, token_hash: TOKEN_HASH }]);

        expect(await fixture.store.findUserIdOfUsableLink(AuthLinkKind.PasswordReset, TOKEN_HASH)).toBe(1);

        const lookup = onlyStatementBeginning(fixture, 'select "reset_tokens"');

        expect(boundValueAfter(lookup, '"reset_tokens"."token_hash" =')).toBe(TOKEN_HASH);
        expect(lookup.text).toContain('"reset_tokens"."expires_at" > now()');
    });

    test("finds nobody for a token of the other kind, so a reset link's token is never taken for a magic link's", async () =>
    {
        const fixture = await linkStoreFor();

        fixture.wiring.database.hold(TABLE_NAMES.resetTokens, [{ id: "a-reset-link", user_id: 1, token_hash: TOKEN_HASH }]);

        expect(await fixture.store.findUserIdOfUsableLink(AuthLinkKind.MagicLink, TOKEN_HASH)).toBeNull();
    });
});

describe("AuthLinkStore — deleting links", () =>
{
    test("deleteById() deletes the one link whose email could not be sent, by its id and nothing else", async () =>
    {
        const fixture = await linkStoreFor();

        await fixture.store.deleteById(AuthLinkKind.PasswordReset, "the-unsent-link");

        expect(fixture.wiring.database.statements().map((statement) => [statement.text, statement.parameters])).toEqual([
            ['delete from "reset_tokens" where "reset_tokens"."id" = $1', ["the-unsent-link"]],
        ]);
    });

    test("deleteEveryLinkOf() deletes the user's links of both kinds", async () =>
    {
        const fixture = await linkStoreFor();

        await fixture.store.deleteEveryLinkOf(1);

        expect(fixture.wiring.database.statements().map((statement) => [statement.text, statement.parameters])).toEqual([
            ['delete from "reset_tokens" where "reset_tokens"."user_id" = $1', [1]],
            ['delete from "magic_login_links" where "magic_login_links"."user_id" = $1', [1]],
        ]);
    });

    test("deleteExpired() deletes, from both tables, only the links whose expiry has passed by the database's clock, and counts them together", async () =>
    {
        const fixture = await linkStoreFor();

        fixture.wiring.database.reshapeAnswerToNextStatementContaining('delete from "reset_tokens"', (answer) => ({ ...answer, affectedCount: 2 }));
        fixture.wiring.database.reshapeAnswerToNextStatementContaining('delete from "magic_login_links"', (answer) => ({ ...answer, affectedCount: 3 }));

        expect(await fixture.store.deleteExpired()).toBe(5);
        expect(fixture.wiring.database.statements().map((statement) => statement.text)).toEqual([
            'delete from "reset_tokens" where "reset_tokens"."expires_at" <= now()',
            'delete from "magic_login_links" where "magic_login_links"."expires_at" <= now()',
        ]);
    });
});

describe("AuthLinkStore — a table the database does not have", () =>
{
    test.each([
        ["making a link", "reset_tokens", async (fixture: LinkStoreFixture) => await issueUnderLock(fixture, AuthLinkKind.PasswordReset)],
        ["finding whose link a token is", "magic_login_links", async (fixture: LinkStoreFixture) => await fixture.store.findUserIdOfUsableLink(AuthLinkKind.MagicLink, TOKEN_HASH)],
        ["deleting a user's links", "magic_login_links", async (fixture: LinkStoreFixture) => await fixture.store.deleteEveryLinkOf(1)],
        ["deleting the expired links", "reset_tokens", async (fixture: LinkStoreFixture) => await fixture.store.deleteExpired()],
    ])("%s is refused with AuthTableMissingError naming the table, so the app is told to run the install", async (_description, tableName, work) =>
    {
        const fixture = await linkStoreFor();

        fixture.wiring.database.failNextStatementContaining(`"${tableName}"`, undefinedTableFailure(tableName));

        const refusal = await FailureCapture.rejection(async () => await work(fixture), AuthTableMissingError);

        expect(refusal.tableName).toBe(tableName);
        expect(refusal.cause).toBeInstanceOf(QueryExecutionError);
    });

    test("any other failure of the database is thrown as it is, never taken for a missing table", async () =>
    {
        const fixture = await linkStoreFor();
        const timeout = new QueryExecutionError("canceling statement due to statement timeout", { sqlState: "57014", sql: "the statement", parameterCount: 0 });

        fixture.wiring.database.failNextStatementContaining('"reset_tokens"', timeout);

        expect(await FailureCapture.rejection(async () => await fixture.store.deleteExpired(), QueryExecutionError)).toBe(timeout);
    });
});

describe("AuthLinkStore — the tables config/auth.ts names", () =>
{
    test("the module's own store reads and writes the reset and magic link tables the app named, and no other", async () =>
    {
        const wiring = await AuthTestWiring.create({
            heldUsers: [TestUsersTable.heldRow()],
            auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, passwords: { table: "app_password_resets" }, magicLinks: { table: "app_sign_in_links" } },
        });

        await Passwords.sendResetLink("ada@example.test");
        await MagicLinks.send("ada@example.test");

        const linkTablesNamed = new Set(wiring.database.statements()
            .map((statement) => /^(?:insert into|delete from|select exists \(select [^)]* from) "([^"]+)"/.exec(statement.text)?.[1])
            .filter((tableName) => tableName !== undefined && tableName !== TestUsersTable.TABLE_NAME));

        expect([...linkTablesNamed].sort()).toEqual(["app_password_resets", "app_sign_in_links"]);
    });
});
