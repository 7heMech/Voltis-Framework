import { describe, expect, test } from "bun:test";
import { UserNotFoundError } from "@voltis/modules/Auth/Errors/UserNotFoundError";
import type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
import type { AuthUserId } from "@voltis/modules/Auth/Types/AuthUserId";
import { RecordNotFoundError } from "@voltis/modules/Database/Errors/RecordNotFoundError";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * `Auth.findUser()`, `findUserOrFail()` and `findUserByEmail()`. What
 * they hand out is what an app shows and passes on, so this file pins
 * that a user is a frozen copy with no password hash and no
 * sessions-invalidated stamp, that an id the key column could never hold
 * and text that is no address answer `null` without a statement being
 * sent, that `findUserOrFail()` names its statement and never the id,
 * and that a retired user is found by no finder and cannot be signed in.
 */

/** The text that leaves a retired user out of a read of a table with soft deletes. */
const LIVE_ROWS_ONLY = "\"users\".\"deleted_at\" is null";

AuthTestWiring.installIsolation();

/** That `user` is a frozen copy of Ada's row with neither of the two columns that never leave the module. */
function expectAdaWithoutSecrets(user: AuthUser | null): void
{
    const row = TestUsersTable.rowOf(user);

    expect(row.id).toBe(1);
    expect(row.email).toBe("ada@example.test");
    expect(Object.isFrozen(row)).toBe(true);
    expect(Object.keys(row)).not.toContain("passwordHash");
    expect(Object.keys(row)).not.toContain("sessionsInvalidatedStamp");
}

describe("Auth.findUser() and Auth.findUserByEmail() — a user who is there", () =>
{
    test("findUser() finds the user by id, and answers a frozen copy holding neither the password hash nor the stamp", async () =>
    {
        const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow({ passwordHash: "$argon2id$held" })] });

        expectAdaWithoutSecrets(await wiring.auth.findUser(1 as AuthUserId));
    });

    test("findUser() given the key as text finds the same user, since the column reads the text as its number", async () =>
    {
        const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow()] });

        expectAdaWithoutSecrets(await wiring.auth.findUser("1" as AuthUserId));
    });

    test("findUserByEmail() looks the address up without the white space around it, as typed, since the column compares without regard to case", async () =>
    {
        const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow()] });

        expectAdaWithoutSecrets(await wiring.auth.findUserByEmail(" \tada@example.test \n"));
        expect(wiring.database.statements()[0]?.parameters[0]).toBe("ada@example.test");
    });

    test("findUserOrFail() answers the same frozen copy for a user who is there", async () =>
    {
        const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow()] });

        expectAdaWithoutSecrets(await wiring.auth.findUserOrFail(1 as AuthUserId));
    });

    test("every finder reads on the write side, by one bound value, and never selects the password hash", async () =>
    {
        const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow()] });

        await wiring.auth.findUser(1 as AuthUserId);
        await wiring.auth.findUserByEmail("ada@example.test");

        const finderStatements = wiring.database.statements();

        expect(finderStatements.map((statement) => statement.side)).toEqual(["write", "write"]);
        expect(finderStatements.map((statement) => statement.text.split(" from ")[1])).toEqual([
            "\"users\" where \"users\".\"id\" = $1 limit $2",
            "\"users\" where \"users\".\"email\" = $1 limit $2",
        ]);
        expect(finderStatements.every((statement) => statement.text.includes("password_hash") === false)).toBe(true);
    });
});

describe("Auth.findUser() and Auth.findUserByEmail() — nobody to find", () =>
{
    test("an id no row has answers null", async () =>
    {
        const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow()] });

        expect(await wiring.auth.findUser(999_999_999 as AuthUserId)).toBeNull();
        expect(wiring.database.statements()).toHaveLength(1);
    });

    test("findUserOrFail() for an id no row has throws UserNotFoundError, a RecordNotFoundError, naming the statement and never the id", async () =>
    {
        const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow()] });

        const refusal = await FailureCapture.rejection(
            async () => await wiring.auth.findUserOrFail(424_242 as AuthUserId),
            UserNotFoundError
        );

        // The HTTP layer's default handler answers every RecordNotFoundError with a 404.
        expect(refusal).toBeInstanceOf(RecordNotFoundError);
        expect(refusal.message).toStartWith("No user matched — statement: select ");
        expect(refusal.message).toContain("where \"users\".\"id\" = $1");
        expect(refusal.message).toContain("Use Auth.findUser(), which answers null, for a lookup that may match nobody.");
        expect(refusal.message).not.toContain("424242");
    });

    // Type-domain cases for a bigint key: an id the column could never hold
    // names no user, and is never sent, since sending it could fail the
    // statement and a transaction with it.
    test.each([
        ["text that is no number", "not-an-id"],
        ["one past the largest bigint", "9223372036854775808"],
        ["one below the smallest bigint", -9_223_372_036_854_775_809n],
        ["a number with a fraction", 1.5],
        ["Infinity", Number.POSITIVE_INFINITY],
        ["null", null],
        ["undefined", undefined],
        ["an array", [1]],
    ] as const)("findUser() given an id that is %s answers null, and no statement is sent", async (_label, unreadableId) =>
    {
        const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow()] });

        expect(await wiring.auth.findUser(unreadableId as unknown as AuthUserId)).toBeNull();
        expect(wiring.database.statements()).toEqual([]);
    });

    test("findUserOrFail() given an id the key could never hold throws UserNotFoundError, and no statement is sent", async () =>
    {
        const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow()] });

        await FailureCapture.rejection(async () => await wiring.auth.findUserOrFail("not-an-id" as AuthUserId), UserNotFoundError);

        expect(wiring.database.statements()).toEqual([]);
    });

    test.each([
        ["text that is no address", "not an address"],
        ["an empty string", ""],
        ["only white space", "  "],
        ["an address one byte over 254", `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(57)}.test`],
        ["a non-ASCII character", "áda@example.test"],
        ["a control character", "ada\x07@example.test"],
        ["a lone surrogate", "ada\udfff@example.test"],
        ["a value that is not text", 42],
    ] as const)("findUserByEmail() given %s answers null, and no statement is sent", async (_label, notAnAddress) =>
    {
        const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow()] });

        expect(await wiring.auth.findUserByEmail(notAnAddress as unknown as string)).toBeNull();
        expect(wiring.database.statements()).toEqual([]);
    });
});

describe("a retired user — found by no finder, and never signed in", () =>
{
    test("on a table with soft deletes, findUser() and findUserByEmail() each leave a retired row out of the statement they send", async () =>
    {
        const wiring = await AuthTestWiring.create({
            usersTable: TestUsersTable.withSoftDeletes,
            heldUsers: [TestUsersTable.heldRow({ deletedAt: TestUsersTable.STORED_AT })],
        });

        await wiring.auth.findUser(1 as AuthUserId);
        await wiring.auth.findUserByEmail("ada@example.test");

        expect(wiring.database.statementTexts()).toHaveLength(2);
        expect(wiring.database.statementTexts().every((statementText) => statementText.includes(` and ${LIVE_ROWS_ONLY} `))).toBe(true);
    });

    test("when the database finds no live row, as for a retired user, each finder answers null and findUserOrFail() throws UserNotFoundError", async () =>
    {
        const wiring = await AuthTestWiring.create({
            usersTable: TestUsersTable.withSoftDeletes,
            heldUsers: [TestUsersTable.heldRow({ deletedAt: TestUsersTable.STORED_AT })],
        });

        // The fake does not evaluate the soft-delete condition, so the
        // database's answer to it is scripted: no live row.
        wiring.database.answerNoRowsToStatementsContaining(LIVE_ROWS_ONLY);

        expect(await wiring.auth.findUser(1 as AuthUserId)).toBeNull();
        expect(await wiring.auth.findUserByEmail("ada@example.test")).toBeNull();
        await FailureCapture.rejection(async () => await wiring.auth.findUserOrFail(1 as AuthUserId), UserNotFoundError);
    });

    test("establishSession() refuses a user the database finds no live row for, with UserNotFoundError, and the visitor stays a guest", async () =>
    {
        const wiring = await AuthTestWiring.create({
            usersTable: TestUsersTable.withSoftDeletes,
            heldUsers: [TestUsersTable.heldRow({ deletedAt: TestUsersTable.STORED_AT })],
        });
        const refusals: UserNotFoundError[] = [];

        wiring.database.answerNoRowsToStatementsContaining(LIVE_ROWS_ONLY);
        wiring.webRoute("POST", "/establish", async (context: RouteContext): Promise<HttpResponse> =>
        {
            refusals.push(await FailureCapture.rejection(
                async () => await context.auth.establishSession(TestUsersTable.appBuiltUser({ id: 1 })),
                UserNotFoundError
            ));

            return context.response.noContent();
        });
        wiring.webRoute("GET", "/whoami", (context: RouteContext): HttpResponse => context.response.json({ id: context.auth.id }));

        const client = wiring.client();
        const establishing = await client.send("POST", "/establish");
        const afterwards = await client.send("GET", "/whoami");

        expect(establishing.response.status).toBe(204);
        expect(refusals).toHaveLength(1);
        expect(wiring.database.statementTexts().filter((statementText) => statementText.includes("from \"users\"")).every(
            (statementText) => statementText.includes(LIVE_ROWS_ONLY)
        )).toBe(true);
        expect(await afterwards.response.json()).toEqual({ id: null });
        expect(wiring.events.namesHeard()).not.toContain("UserSignedInEvent");
    });
});
