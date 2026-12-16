import { describe, expect, test } from "bun:test";
import { InvalidNewUserError } from "#voltis/modules/Auth/Errors/InvalidNewUserError";
import { ReservedUserColumnError } from "#voltis/modules/Auth/Errors/ReservedUserColumnError";
import { AuthTableMissingError } from "#voltis/modules/Auth/Errors/AuthTableMissingError";
import { UnknownUserColumnError } from "#voltis/modules/Auth/Errors/UnknownUserColumnError";
import { UserInsertSkippedError } from "#voltis/modules/Auth/Errors/UserInsertSkippedError";
import { UserCreatedEvent } from "#voltis/modules/Auth/Events/UserCreatedEvent";
import { EmailTakenException } from "#voltis/modules/Auth/Exceptions/EmailTakenException";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import type { TestNewUser } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * `Auth.createUser()`, the one way a user row is made. What a sign-up
 * form sends can reach it, so it refuses, before any SQL and before the
 * password is hashed, every column only the framework sets and every
 * key that is not a column, and it never echoes a password or an address
 * in its errors. This file pins those refusals, the row and the event it
 * makes, and how it tells a taken address from an insert something on
 * the table skipped. The transactions around the call are pinned in
 * `AuthInTransactions.test.ts`.
 */

const PASSWORD = "correct horse battery staple";

/** Text in a password that no message may repeat, wherever the password ends up. */
const PASSWORD_MARK = "pw-mark-7f3a";

/** An address of exactly 254 bytes, the longest a user can have: 64 + 1 + 189. */
const LONGEST_ADDRESS = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(56)}.test`;

/** One byte longer than any address a user can have. */
const ADDRESS_ONE_BYTE_TOO_LONG = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(57)}.test`;

AuthTestWiring.installIsolation();

/** Grace, a new user with a password and one column of the app's own, with `overrides` laid over her values. */
function grace(overrides: Partial<TestNewUser> = {}): TestNewUser
{
    return { email: "grace@example.test", password: PASSWORD, firstName: "Grace", ...overrides };
}

/** The users rows the INSERTs sent, by column, in the order they were sent. */
function insertedUserCells(wiring: AuthTestWiring): readonly ReadonlyMap<string, unknown>[]
{
    return wiring.database.insertedRowsSoFar()
        .filter((insertedRow) => insertedRow.tableName === TestUsersTable.TABLE_NAME)
        .map((insertedRow) => insertedRow.cells);
}

/** The one users row an INSERT sent. Fails loud when there was none, or more than one. */
function onlyInsertedUser(wiring: AuthTestWiring): ReadonlyMap<string, unknown>
{
    const insertedCells = insertedUserCells(wiring);
    const [onlyCells] = insertedCells;

    if (onlyCells === undefined || insertedCells.length !== 1)
    {
        throw new Error(`Expected one users row to be inserted, and ${String(insertedCells.length)} were.`);
    }

    return onlyCells;
}

/** The key the fake gave the one users row an INSERT sent. */
function onlyInsertedUserKey(wiring: AuthTestWiring): unknown
{
    const insertedUsers = wiring.database.insertedRowsSoFar().filter((insertedRow) => insertedRow.tableName === TestUsersTable.TABLE_NAME);

    expect(insertedUsers).toHaveLength(1);

    return insertedUsers[0]?.key;
}

/**
 * That a refusal left nothing behind it: no statement was sent, no
 * password was hashed and no event was dispatched.
 */
function expectNothingSentHashedOrDispatched(wiring: AuthTestWiring): void
{
    expect(wiring.database.statements()).toEqual([]);
    expect(wiring.hashes.hashCount).toBe(0);
    expect(wiring.events.namesHeard()).toEqual([]);
}

describe("Auth.createUser() — the user it makes", () =>
{
    test("inserts the row and answers it as a frozen copy that holds neither the password hash nor the sessions-invalidated stamp", async () =>
    {
        const wiring = await AuthTestWiring.create();

        const user = TestUsersTable.rowOf(await wiring.auth.createUser(TestUsersTable.newUser(grace())));

        expect(user.email).toBe("grace@example.test");
        expect(user.firstName).toBe("Grace");
        expect(Object.isFrozen(user)).toBe(true);
        expect(Object.keys(user)).not.toContain("passwordHash");
        expect(Object.keys(user)).not.toContain("sessionsInvalidatedStamp");
    });

    test("stores a hash that verifies the password, and the plain password is bound to no statement", async () =>
    {
        const wiring = await AuthTestWiring.create();

        await wiring.auth.createUser(TestUsersTable.newUser(grace()));

        const storedHash = String(onlyInsertedUser(wiring).get("password_hash"));

        expect(storedHash).toStartWith("$argon2id$");
        expect(await wiring.hashes.verify(PASSWORD, storedHash)).toBe(true);
        expect(wiring.database.statements().flatMap((statement) => statement.parameters)).not.toContain(PASSWORD);
    });

    test("dispatches UserCreatedEvent once the row stands, carrying the id the table gave it and plain values, never the row", async () =>
    {
        const wiring = await AuthTestWiring.create();

        await wiring.auth.createUser(TestUsersTable.newUser(grace()));

        const created = wiring.events.onlyEventOf(UserCreatedEvent);

        expect(onlyInsertedUserKey(wiring)).toBe(101);
        expect(created.userId).toBe(101);
        expect(created.hasPassword).toBe(true);
        expect(created.isEmailVerified).toBe(false);
        expect(Object.keys(created).sort()).toEqual(["eventId", "hasPassword", "isEmailVerified", "occurredAt", "userId"]);
    });

    test("a user made with no password, for an account someone else makes for a person, is stored with no hash, and the event says so", async () =>
    {
        const wiring = await AuthTestWiring.create();

        await wiring.auth.createUser(TestUsersTable.newUser({ email: "grace@example.test", firstName: "Grace" }));

        expect(onlyInsertedUser(wiring).get("password_hash")).toBeNull();
        expect(wiring.hashes.hashCount).toBe(0);
        expect(wiring.events.onlyEventOf(UserCreatedEvent).hasPassword).toBe(false);
    });

    test("{ emailVerified: true } marks the address verified from the start, at the clock's time, and the event says so", async () =>
    {
        const wiring = await AuthTestWiring.create();

        const user = TestUsersTable.rowOf(await wiring.auth.createUser(TestUsersTable.newUser(grace()), { emailVerified: true }));

        expect(user.emailVerifiedAt?.equals(AuthTestWiring.FROZEN_AT)).toBe(true);
        expect(Object.keys(user)).not.toContain("passwordHash");
        expect(wiring.events.onlyEventOf(UserCreatedEvent).isEmailVerified).toBe(true);
    });

    test("without that option the address starts unverified, since nobody has proved they own it", async () =>
    {
        const wiring = await AuthTestWiring.create();

        await wiring.auth.createUser(TestUsersTable.newUser(grace()), { emailVerified: false });

        expect(onlyInsertedUser(wiring).get("email_verified_at")).toBeNull();
    });

    test("the address is stored without the white space around it and with its letter case kept, since the email column compares without regard to case", async () =>
    {
        const wiring = await AuthTestWiring.create();

        await wiring.auth.createUser(TestUsersTable.newUser(grace({ email: " \tGrace@Example.TEST \n" })));

        expect(onlyInsertedUser(wiring).get("email")).toBe("Grace@Example.TEST");
    });

    test("the sessions-invalidated stamp is left for the database to fill, so the insert never sends one", async () =>
    {
        const wiring = await AuthTestWiring.create();

        await wiring.auth.createUser(TestUsersTable.newUser(grace()));

        const [insertStatement] = wiring.database.statementTexts();

        expect(insertStatement).toStartWith("insert into \"users\" (");
        expect(insertStatement?.split(" values ")[0]).not.toContain("sessions_invalidated_stamp");
        expect([...onlyInsertedUser(wiring).keys()]).not.toContain("sessions_invalidated_stamp");
    });

    test("a password is hashed exactly as given, so spaces at each end are part of it", async () =>
    {
        const wiring = await AuthTestWiring.create();
        const spacedPassword = `  ${PASSWORD}  `;

        await wiring.auth.createUser(TestUsersTable.newUser(grace({ password: spacedPassword })));

        const storedHash = String(onlyInsertedUser(wiring).get("password_hash"));

        expect(await wiring.hashes.verify(spacedPassword, storedHash)).toBe(true);
        expect(await wiring.hashes.verify(PASSWORD, storedHash)).toBe(false);
    });

    test.each([
        ["the longest address a user can have, 254 bytes", LONGEST_ADDRESS],
        ["an address with a plus and a subdomain", "grace+auth@mail.example.test"],
    ] as const)("%s is accepted and stored as given", async (_label, emailAddress) =>
    {
        const wiring = await AuthTestWiring.create();

        await wiring.auth.createUser(TestUsersTable.newUser(grace({ email: emailAddress })));

        expect(onlyInsertedUser(wiring).get("email")).toBe(emailAddress);
    });

    test("a long password of 10,000 characters is accepted, and verifies", async () =>
    {
        const wiring = await AuthTestWiring.create();
        const longPassword = "p".repeat(10_000);

        await wiring.auth.createUser(TestUsersTable.newUser(grace({ password: longPassword })));

        expect(await wiring.hashes.verify(longPassword, String(onlyInsertedUser(wiring).get("password_hash")))).toBe(true);
    });
});

describe("Auth.createUser() — columns that never come from input, refused before any SQL", () =>
{
    // A sign-up form spread into the call must never set its own id, hash,
    // verified state or stamp. Each refusal names the column, says what to
    // do instead, and never repeats the value it was given.
    test.each([
        ["id", { id: 424_242 }, "424242"],
        ["passwordHash", { passwordHash: `$argon2id$${PASSWORD_MARK}` }, PASSWORD_MARK],
        ["emailVerifiedAt", { emailVerifiedAt: "2026-01-01T00:00:00Z" }, "2026-01-01"],
        ["sessionsInvalidatedStamp", { sessionsInvalidatedStamp: `chosen-${PASSWORD_MARK}` }, PASSWORD_MARK],
    ] as const)("%s is ReservedUserColumnError naming the column, and nothing is hashed, sent or dispatched", async (columnName, extraValues, valueText) =>
    {
        const wiring = await AuthTestWiring.create();

        const refusal = await FailureCapture.rejection(
            async () => await wiring.auth.createUser(TestUsersTable.newUser({ ...grace(), ...extraValues } as TestNewUser)),
            ReservedUserColumnError
        );

        expect(refusal.columnName).toBe(columnName);
        expect(refusal.message).toContain(`'${columnName}', a column only the framework sets`);
        expect(refusal.message).not.toContain(valueText);
        expect(refusal.message).not.toContain(PASSWORD);
        expectNothingSentHashedOrDispatched(wiring);
    });

    test("the refusal of passwordHash tells the caller to pass the plain password, and of emailVerifiedAt to pass the option", async () =>
    {
        const wiring = await AuthTestWiring.create();

        const hashRefusal = await FailureCapture.rejection(
            async () => await wiring.auth.createUser(TestUsersTable.newUser({ ...grace(), passwordHash: "x" } as TestNewUser)),
            ReservedUserColumnError
        );
        const verifiedRefusal = await FailureCapture.rejection(
            async () => await wiring.auth.createUser(TestUsersTable.newUser({ ...grace(), emailVerifiedAt: null } as TestNewUser)),
            ReservedUserColumnError
        );

        expect(hashRefusal.message).toContain("Pass the plain password as `password`");
        expect(verifiedRefusal.message).toContain("pass `{ emailVerified: true }` as the second argument");
    });

    test("a key that is not a column of the users table is UnknownUserColumnError, naming a key written like a column, and nothing is sent", async () =>
    {
        const wiring = await AuthTestWiring.create();

        const refusal = await FailureCapture.rejection(
            async () => await wiring.auth.createUser(TestUsersTable.newUser({ ...grace(), isAdmin: true } as TestNewUser)),
            UnknownUserColumnError
        );

        expect(refusal.key).toBe("isAdmin");
        expect(refusal.message).toContain("the key 'isAdmin', which is not a column of the users table");
        expectNothingSentHashedOrDispatched(wiring);
    });

    test.each([
        ["a key holding markup", "<script>alert(1)</script>"],
        ["a key holding a control character", "first\x1bName"],
        ["a key longer than a column's name can be", "k".repeat(64)],
    ] as const)("%s is refused without being repeated, since it may be text a visitor sent", async (_label, strangeKey) =>
    {
        const wiring = await AuthTestWiring.create();

        const refusal = await FailureCapture.rejection(
            async () => await wiring.auth.createUser(TestUsersTable.newUser({ ...grace(), [strangeKey]: "x" } as TestNewUser)),
            UnknownUserColumnError
        );

        expect(refusal.key).toBeNull();
        expect(refusal.message).toContain("a key that is not written like a column's name");
        expect(refusal.message).not.toContain(strangeKey);
        expectNothingSentHashedOrDispatched(wiring);
    });

    test("only the input's own keys are read: a reserved column it inherits is neither refused nor inserted", async () =>
    {
        const wiring = await AuthTestWiring.create();
        const input = Object.assign(Object.create({ id: 424_242, passwordHash: `$argon2id$${PASSWORD_MARK}` }) as object, grace());

        await wiring.auth.createUser(TestUsersTable.newUser(input as TestNewUser));

        const insertedCells = onlyInsertedUser(wiring);

        expect(insertedCells.has("id")).toBe(false);
        expect(String(insertedCells.get("password_hash"))).not.toContain(PASSWORD_MARK);
    });
});

describe("Auth.createUser() — an address or a password that cannot be used, refused before any SQL", () =>
{
    // Type-domain cases for an address from outside. Every refusal is
    // InvalidNewUserError on `email`, and never repeats what was given.
    test.each([
        ["an address one byte over 254", ADDRESS_ONE_BYTE_TOO_LONG],
        ["an empty string", ""],
        ["only white space", " \t "],
        ["text that is no address", "not an address"],
        ["a non-ASCII character", "grâce@example.test"],
        ["a control character", "gra\x00ce@example.test"],
        ["a lone surrogate", "gra\ud800ce@example.test"],
        ["a value that is not text", 12_345],
        ["no address at all", undefined],
    ] as const)("%s is InvalidNewUserError on email, and nothing is hashed, sent or dispatched", async (_label, emailAddress) =>
    {
        const wiring = await AuthTestWiring.create();
        const input: Record<string, unknown> = { password: PASSWORD, firstName: "Grace" };

        if (emailAddress !== undefined)
        {
            input["email"] = emailAddress;
        }

        const refusal = await FailureCapture.rejection(
            async () => await wiring.auth.createUser(TestUsersTable.newUser(input as TestNewUser)),
            InvalidNewUserError
        );

        expect(refusal.field).toBe("email");
        expect(refusal.message).toContain("`email` must be an email address");
        expect(refusal.message).not.toContain(PASSWORD);

        if (typeof emailAddress === "string" && emailAddress.trim() !== "")
        {
            expect(refusal.message).not.toContain(emailAddress);
        }

        expectNothingSentHashedOrDispatched(wiring);
    });

    // Type-domain cases for a password from outside.
    test.each([
        ["an empty password", ""],
        ["a password that is not text", 12_345],
        ["a password holding a lone surrogate, which has no UTF-8 form", `${PASSWORD_MARK}\ud800-half`],
        ["a password holding a lone low surrogate", `${PASSWORD_MARK}\udc00`],
    ] as const)("%s is InvalidNewUserError on password, whose message holds no password", async (_label, password) =>
    {
        const wiring = await AuthTestWiring.create();

        const refusal = await FailureCapture.rejection(
            async () => await wiring.auth.createUser(TestUsersTable.newUser({ ...grace(), password: password as string })),
            InvalidNewUserError
        );

        expect(refusal.field).toBe("password");
        expect(refusal.message).toContain("`password` must be well-formed text that is not empty");
        expect(refusal.message).not.toContain(PASSWORD_MARK);
        expectNothingSentHashedOrDispatched(wiring);
    });

    test.each([
        ["null", null],
        ["an array", [grace()]],
        ["a string", "grace@example.test"],
    ] as const)("input that is %s, not one object, is InvalidNewUserError on the input", async (_label, input) =>
    {
        const wiring = await AuthTestWiring.create();

        const refusal = await FailureCapture.rejection(
            async () => await wiring.auth.createUser(TestUsersTable.newUser(input as unknown as TestNewUser)),
            InvalidNewUserError
        );

        expect(refusal.field).toBe("input");
        expect(refusal.message).toContain("it takes one object holding the new user's values");
        expectNothingSentHashedOrDispatched(wiring);
    });

    test.each([
        ["text", "yes"],
        ["a number", 1],
        ["null", null],
    ] as const)("an emailVerified option that is %s, not true or false, is InvalidNewUserError naming the option, and nothing is sent", async (_label, optionValue) =>
    {
        const wiring = await AuthTestWiring.create();

        const refusal = await FailureCapture.rejection(
            async () => await wiring.auth.createUser(
                TestUsersTable.newUser(grace()),
                { emailVerified: optionValue } as unknown as { readonly emailVerified: boolean }
            ),
            InvalidNewUserError
        );

        expect(refusal.field).toBe("input");
        expect(refusal.message).toContain("the `emailVerified` option must be true or false when it is given");
        expectNothingSentHashedOrDispatched(wiring);
    });
});

describe("Auth.createUser() — an address that is taken, and an insert that was skipped", () =>
{
    test("an address a user already holds is EmailTakenException, answered as a failed check of the email field, with no event", async () =>
    {
        const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow({ email: "grace@example.test" })] });

        const refusal = await FailureCapture.rejection(
            async () => await wiring.auth.createUser(TestUsersTable.newUser(grace())),
            EmailTakenException
        );

        expect(refusal.errors).toEqual({ email: [EmailTakenException.MESSAGE] });
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("the insert skips a clash on the address rather than failing, so a taken address fails no transaction around the call", async () =>
    {
        const wiring = await AuthTestWiring.create();

        await wiring.auth.createUser(TestUsersTable.newUser(grace()));

        expect(wiring.database.statementTexts()[0]).toContain(" on conflict (\"email\") do nothing returning ");
    });

    test("a retired user's address is still taken: the check that tells a clash from a skipped insert reads retired rows too", async () =>
    {
        const wiring = await AuthTestWiring.create({
            usersTable: TestUsersTable.withSoftDeletes,
            heldUsers: [TestUsersTable.heldRow({ email: "grace@example.test", deletedAt: TestUsersTable.STORED_AT })],
        });

        await FailureCapture.rejection(async () => await wiring.auth.createUser(TestUsersTable.newUser(grace())), EmailTakenException);

        const existenceCheck = wiring.database.statementTexts().find((statementText) => statementText.startsWith("select exists ("));

        expect(existenceCheck).toContain("where \"users\".\"email\" = $1");
        expect(existenceCheck).not.toContain("\"deleted_at\" is null");
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("an insert something on the users table skipped, with no user holding the address, is UserInsertSkippedError, not EmailTakenException, and names no address", async () =>
    {
        const wiring = await AuthTestWiring.create();

        // A trigger of the app's own that returns NULL stores nothing and raises no error.
        wiring.database.answerNoRowsToNextStatementContaining("insert into \"users\"");

        const refusal = await FailureCapture.rejection(
            async () => await wiring.auth.createUser(TestUsersTable.newUser(grace())),
            UserInsertSkippedError
        );

        expect(refusal).not.toBeInstanceOf(EmailTakenException);
        expect(refusal.message).toContain("the insert was skipped without an error rather than refused for a taken address");
        expect(refusal.message).not.toContain("grace@example.test");
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("with something on the table skipping inserts, a taken address is still EmailTakenException, since a row holds it", async () =>
    {
        const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow({ email: "grace@example.test" })] });

        wiring.database.answerNoRowsToNextStatementContaining("insert into \"users\"");

        await FailureCapture.rejection(async () => await wiring.auth.createUser(TestUsersTable.newUser(grace())), EmailTakenException);

        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("a users table the database does not have is AuthTableMissingError, naming the table and the command that creates it", async () =>
    {
        const wiring = await AuthTestWiring.create();

        wiring.database.failNextStatementContaining(
            "insert into \"users\"",
            new QueryExecutionError("relation \"users\" does not exist", { sqlState: "42P01", sql: "insert into \"users\"", parameterCount: 6 })
        );

        const refusal = await FailureCapture.rejection(
            async () => await wiring.auth.createUser(TestUsersTable.newUser(grace())),
            AuthTableMissingError
        );

        expect(refusal.tableName).toBe("users");
        expect(refusal.message).toContain("Run 'bun voltis auth:install-tables'");
        expect(wiring.events.namesHeard()).toEqual([]);
    });
});
