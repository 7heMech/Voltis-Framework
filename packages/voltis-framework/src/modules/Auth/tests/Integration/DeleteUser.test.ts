import { describe, expect, test } from "bun:test";
import { UserIdType } from "@voltis/modules/Auth/Enums/UserIdType";
import { InvalidAuthOptionError } from "@voltis/modules/Auth/Errors/InvalidAuthOptionError";
import { UserDeletedEvent } from "@voltis/modules/Auth/Events/UserDeletedEvent";
import type { AuthUserId } from "@voltis/modules/Auth/Types/AuthUserId";
import type { DeleteUserOptions } from "@voltis/modules/Auth/Types/DeleteUserOptions";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { flushTestLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * `Auth.deleteUser()`, which removes a user, or retires them when the
 * users table has soft deletes. A deleted user must stop being signed in
 * anywhere, so this file pins that every session of theirs is revoked
 * under the id the table holds, whatever spelling of it the caller
 * passed, that their reset links, magic links and codes go with the row,
 * that `UserDeletedEvent` follows the delete, and what happens when the
 * revocation or the delete fails. Which transactions the call may join,
 * and when its event goes out there, is pinned in
 * `AuthInTransactions.test.ts`.
 *
 * The fake database deletes nothing, so each case scripts the row the
 * delete's `RETURNING` hands back, as Postgres would, and pins what the
 * module does with it. The live tier shows the rows gone.
 */

/** Ada's id in the uuid table, as the table stores it. */
const ADA_UUID = "0197a77e-1000-7000-8000-00000000ada1";

/** The three statements that delete a user's links and codes, by their start. */
const LINK_AND_CODE_DELETES: readonly string[] = [
    "delete from \"reset_tokens\" where \"reset_tokens\".\"user_id\" = $1",
    "delete from \"magic_login_links\" where \"magic_login_links\".\"user_id\" = $1",
    "delete from \"email_verification_codes\" where \"email_verification_codes\".\"user_id\" = $1",
];

AuthTestWiring.installIsolation();

/**
 * Makes the next statement that starts with `statementStart` hand back
 * `storedId` as the row it removed, as Postgres's `RETURNING` does with
 * the key as the table stores it. The statement returns the key under
 * the alias `c0`.
 */
function answerRemovalWithStoredId(wiring: AuthTestWiring, statementStart: string, storedId: number | string): void
{
    wiring.database.reshapeAnswerToNextStatementContaining(statementStart, () => ({
        rows: [{ c0: storedId }],
        affectedCount: 1,
        columnNames: ["c0"],
    }));
}

/** A wiring whose fake holds Ada (id 1) and one live session of hers. */
async function wiringWithSignedInAda(options: AuthTestWiringOptions = {}): Promise<AuthTestWiring>
{
    const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow()], ...options });

    await wiring.sessionWiring.withSession({ userId: 1 });

    return wiring;
}

/** The statements that deleted the user's links and codes, with what each was bound. */
function linkAndCodeDeletes(wiring: AuthTestWiring): readonly { readonly text: string; readonly parameters: readonly unknown[] }[]
{
    return wiring.database.statements().filter((statement) => LINK_AND_CODE_DELETES.includes(statement.text));
}

describe("Auth.deleteUser() — a user deleted with no transaction around the call", () =>
{
    test("given a bigint key as text, it answers true, revokes the user's sessions at once, and UserDeletedEvent carries the id the table holds", async () =>
    {
        const wiring = await wiringWithSignedInAda();

        answerRemovalWithStoredId(wiring, "delete from \"users\"", 1);

        const wasDeleted = await wiring.auth.deleteUser("1" as AuthUserId);

        // The id the table hands back, a number, is what a session was
        // attached under; the caller's text would be another id.
        expect(wasDeleted).toBe(true);
        expect(wiring.storedSessionCountOf(1)).toBe(0);
        expect(wiring.events.namesHeard()).toEqual(["SessionsRevokedEvent", "UserDeletedEvent"]);
        expect(wiring.events.onlyEventOf(UserDeletedEvent).userId).toBe(1);
        expect(wiring.events.onlyEventOf(UserDeletedEvent).wasRetired).toBe(false);
    });

    test("given a uuid key in capitals, the sessions, the links and the event all go by the lowercase id the table holds", async () =>
    {
        const wiring = await AuthTestWiring.create({
            sessions: { session: { userIdType: UserIdType.Uuid } },
            heldUsers: [TestUsersTable.heldRow({ id: ADA_UUID })],
        });

        await wiring.sessionWiring.withSession({ userId: ADA_UUID });
        answerRemovalWithStoredId(wiring, "delete from \"users\"", ADA_UUID);

        expect(await wiring.auth.deleteUser(ADA_UUID.toUpperCase() as AuthUserId)).toBe(true);
        expect(wiring.storedSessionCountOf(ADA_UUID)).toBe(0);
        expect(wiring.events.onlyEventOf(UserDeletedEvent).userId).toBe(ADA_UUID);
        expect(linkAndCodeDeletes(wiring).map((statement) => statement.parameters)).toEqual([[ADA_UUID], [ADA_UUID], [ADA_UUID]]);
    });

    test("the user's reset links, magic links and codes are deleted by the row's own id, in one transaction with the row", async () =>
    {
        const wiring = await wiringWithSignedInAda();

        answerRemovalWithStoredId(wiring, "delete from \"users\"", 1);
        await wiring.auth.deleteUser("1" as AuthUserId);

        expect(wiring.database.statementTexts()).toEqual([
            "begin",
            "delete from \"users\" where \"users\".\"id\" = $1 returning \"users\".\"id\" as \"c0\"",
            ...LINK_AND_CODE_DELETES,
            "commit",
        ]);
        expect(linkAndCodeDeletes(wiring).map((statement) => statement.parameters)).toEqual([[1], [1], [1]]);
    });

    test("a user already gone answers false: no link or code is touched, no session is revoked and no event is dispatched", async () =>
    {
        const wiring = await wiringWithSignedInAda();

        // Unscripted, the fake's DELETE hands back no row, as Postgres does for an id no row has.
        expect(await wiring.auth.deleteUser(1 as AuthUserId)).toBe(false);
        expect(linkAndCodeDeletes(wiring)).toEqual([]);
        expect(wiring.storedSessionCountOf(1)).toBe(1);
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    // Type-domain cases for a bigint key: an id the column could never
    // hold names no user, and is never sent, since sending it could fail
    // the statement and a transaction with it.
    test.each([
        ["text that is no number", "not-an-id"],
        ["one past the largest bigint", "9223372036854775808"],
        ["one below the smallest bigint", -9_223_372_036_854_775_809n],
        ["a number with a fraction", 1.5],
        ["NaN", Number.NaN],
        ["null", null],
        ["an object", { id: 1 }],
    ] as const)("an id that is %s answers false, and no statement is sent", async (_label, unreadableId) =>
    {
        const wiring = await wiringWithSignedInAda();

        expect(await wiring.auth.deleteUser(unreadableId as unknown as AuthUserId)).toBe(false);
        expect(wiring.database.statements()).toEqual([]);
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test.each([
        ["text that is no uuid", "not-a-uuid"],
        ["a uuid one character short", ADA_UUID.slice(0, -1)],
        ["a number", 12_345],
    ] as const)("with a uuid key, an id that is %s answers false, and no statement is sent", async (_label, unreadableId) =>
    {
        const wiring = await AuthTestWiring.create({ sessions: { session: { userIdType: UserIdType.Uuid } } });

        expect(await wiring.auth.deleteUser(unreadableId as unknown as AuthUserId)).toBe(false);
        expect(wiring.database.statements()).toEqual([]);
    });

    test.each([
        ["text", "yes"],
        ["a number", 1],
        ["null", null],
    ] as const)("a hardDelete option that is %s, not true or false, is InvalidAuthOptionError naming the call and the option, and nothing is deleted", async (_label, optionValue) =>
    {
        const wiring = await wiringWithSignedInAda();

        const refusal = await FailureCapture.rejection(
            async () => await wiring.auth.deleteUser(1 as AuthUserId, { hardDelete: optionValue } as unknown as DeleteUserOptions),
            InvalidAuthOptionError
        );

        expect(refusal.call).toBe("Auth.deleteUser()");
        expect(refusal.optionName).toBe("hardDelete");
        expect(refusal.message).toContain("must be true or false when it is given");
        expect(wiring.database.statements()).toEqual([]);
        expect(wiring.storedSessionCountOf(1)).toBe(1);
    });
});

describe("Auth.deleteUser() — inside a caller's transaction", () =>
{
    test("inside a caller's transaction, the links and codes are deleted in it with the row, so its rollback restores them all", async () =>
    {
        const wiring = await wiringWithSignedInAda();

        answerRemovalWithStoredId(wiring, "delete from \"users\"", 1);

        await FailureCapture.rejection(async () => await wiring.database.manager.connection().transaction(async () =>
        {
            await wiring.auth.deleteUser(1 as AuthUserId);

            throw new Error("the caller's own work failed");
        }));

        expect(wiring.database.statementTexts()).toEqual([
            "begin",
            "delete from \"users\" where \"users\".\"id\" = $1 returning \"users\".\"id\" as \"c0\"",
            ...LINK_AND_CODE_DELETES,
            "rollback",
        ]);
    });
});

describe("Auth.deleteUser() — a users table with soft deletes", () =>
{
    test("the row is retired and kept: its deleted_at is set to the clock's time, only while it is live, and UserDeletedEvent says it was retired", async () =>
    {
        const wiring = await wiringWithSignedInAda({ usersTable: TestUsersTable.withSoftDeletes });

        answerRemovalWithStoredId(wiring, "update \"users\" set", 1);

        expect(await wiring.auth.deleteUser(1 as AuthUserId)).toBe(true);

        const retirement = wiring.database.statements().find((statement) => statement.text.startsWith("update \"users\" set"));

        expect(retirement?.text).toBe(
            "update \"users\" set \"deleted_at\" = $1, \"updated_at\" = $2 where \"users\".\"id\" = $3 and \"users\".\"deleted_at\" is null " +
            "returning \"users\".\"id\" as \"c0\""
        );
        expect((retirement?.parameters[0] as Instant).equals(AuthTestWiring.FROZEN_AT)).toBe(true);
        expect(wiring.database.statementTexts().some((statementText) => statementText.startsWith("delete from \"users\""))).toBe(false);
        expect(wiring.storedSessionCountOf(1)).toBe(0);
        expect(wiring.events.onlyEventOf(UserDeletedEvent).wasRetired).toBe(true);
    });

    test("retiring a user deletes their links and codes too, in the same transaction", async () =>
    {
        const wiring = await wiringWithSignedInAda({ usersTable: TestUsersTable.withSoftDeletes });

        answerRemovalWithStoredId(wiring, "update \"users\" set", 1);
        await wiring.auth.deleteUser(1 as AuthUserId);

        expect(wiring.database.statementTexts().slice(2)).toEqual([...LINK_AND_CODE_DELETES, "commit"]);
    });

    test("deleting a retired user again answers false with no event: the retirement matches live rows only", async () =>
    {
        const wiring = await AuthTestWiring.create({
            usersTable: TestUsersTable.withSoftDeletes,
            heldUsers: [TestUsersTable.heldRow({ deletedAt: TestUsersTable.STORED_AT })],
        });

        // The statement's `deleted_at is null` finds no row, so the database hands back none.
        expect(await wiring.auth.deleteUser(1 as AuthUserId)).toBe(false);
        expect(wiring.database.statementTexts().find((statementText) => statementText.startsWith("update \"users\" set"))).toContain("and \"users\".\"deleted_at\" is null");
        expect(linkAndCodeDeletes(wiring)).toEqual([]);
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("{ hardDelete: true } on a retired user deletes the row for good, by id alone, and the event says it was not retired", async () =>
    {
        const wiring = await AuthTestWiring.create({
            usersTable: TestUsersTable.withSoftDeletes,
            heldUsers: [TestUsersTable.heldRow({ deletedAt: TestUsersTable.STORED_AT })],
        });

        answerRemovalWithStoredId(wiring, "delete from \"users\"", 1);

        expect(await wiring.auth.deleteUser(1 as AuthUserId, { hardDelete: true })).toBe(true);
        expect(wiring.database.statementTexts()[1]).toBe("delete from \"users\" where \"users\".\"id\" = $1 returning \"users\".\"id\" as \"c0\"");
        expect(wiring.events.onlyEventOf(UserDeletedEvent).wasRetired).toBe(false);
    });

    test("{ hardDelete: true } on a live user deletes the row, its links and codes, revokes the sessions and answers true", async () =>
    {
        const wiring = await wiringWithSignedInAda({ usersTable: TestUsersTable.withSoftDeletes });

        answerRemovalWithStoredId(wiring, "delete from \"users\"", 1);

        expect(await wiring.auth.deleteUser(1 as AuthUserId, { hardDelete: true })).toBe(true);
        expect(wiring.database.statementTexts()).toEqual([
            "begin",
            "delete from \"users\" where \"users\".\"id\" = $1 returning \"users\".\"id\" as \"c0\"",
            ...LINK_AND_CODE_DELETES,
            "commit",
        ]);
        expect(wiring.storedSessionCountOf(1)).toBe(0);
        expect(wiring.events.onlyEventOf(UserDeletedEvent).wasRetired).toBe(false);
    });
});

describe("Auth.deleteUser() — when something fails", () =>
{
    test("a revocation that fails is logged on the Auth channel, UserDeletedEvent still goes out, and the failure is thrown after it", async () =>
    {
        const wiring = await wiringWithSignedInAda();
        const storeFailure = new Error("the session store could not be reached");

        wiring.sessionWiring.driver.failNext("deleteForUser", storeFailure);
        answerRemovalWithStoredId(wiring, "delete from \"users\"", 1);

        const thrown = await FailureCapture.rejection(async () => await wiring.auth.deleteUser(1 as AuthUserId));

        await flushTestLogger();

        const failureRecords = wiring.log.records().filter((record) => record.channel === "Auth" && record.level === LogLevel.ERROR);

        expect(thrown).toBe(storeFailure);
        expect(wiring.events.namesHeard()).toEqual(["UserDeletedEvent"]);
        expect(failureRecords).toHaveLength(1);
        expect(failureRecords[0]?.message).toStartWith("A deleted user's sessions could not be revoked.");
        expect(failureRecords[0]?.context["userId"]).toBe(1);
        expect(failureRecords[0]?.context["error"]).toBe("the session store could not be reached");
        // The delete stands: its transaction committed before the revocation was tried.
        expect(wiring.database.statementTexts().at(-1)).toBe("commit");
    });

    test("a delete the database refuses, as a row of the app's own that still refers to the user makes it, rolls back with the links, revokes nothing and dispatches nothing", async () =>
    {
        const wiring = await wiringWithSignedInAda();
        const refusal = new QueryExecutionError(
            "update or delete on table \"users\" violates foreign key constraint \"orders_user_id_fkey\" on table \"orders\"",
            { sqlState: "23503", sql: "delete from \"users\"", parameterCount: 1 }
        );

        wiring.database.failNextStatementContaining("delete from \"users\"", refusal);

        expect(await FailureCapture.rejection(async () => await wiring.auth.deleteUser(1 as AuthUserId))).toBe(refusal);
        expect(wiring.database.statementTexts()).toEqual([
            "begin",
            "delete from \"users\" where \"users\".\"id\" = $1 returning \"users\".\"id\" as \"c0\"",
            "rollback",
        ]);
        expect(wiring.storedSessionCountOf(1)).toBe(1);
        expect(wiring.events.namesHeard()).toEqual([]);
    });
});
