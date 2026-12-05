import { afterEach, describe, expect, test } from "bun:test";
import { db } from "@voltis/modules/Database/Helpers/db";
import { AuthStatementAnswers } from "@voltis/modules/Testing/Internal/Auth/AuthStatementAnswers";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";

/**
 * The scripted answers the password, link, change-of-address and delete
 * suites give the fake database for the Auth module's own statements. A
 * case built on one trusts it to answer only the statement it names,
 * once, with the shape Postgres gives, so these cases send each
 * statement as text and pin what comes back, and what the next matching
 * statement answers after it.
 */

const NEW_STAMP = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

const boundDatabases: FakeOrmDatabase[] = [];

/** A fake database holding Ada's row, released after each case. */
function databaseWithAda(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind().hold(TestUsersTable.TABLE_NAME, [TestUsersTable.heldRow()]);

    boundDatabases.push(database);

    return database;
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("AuthStatementAnswers", () =>
{
    test.each([
        ["passwordWritten()", AuthStatementAnswers.PASSWORD_WRITE, AuthStatementAnswers.passwordWritten],
        ["addressWritten()", AuthStatementAnswers.ADDRESS_WRITE, AuthStatementAnswers.addressWritten],
    ])("%s answers the next write with the stamp given, once, and leaves other statements alone", async (_method, fragment, scriptAnswer) =>
    {
        const database = databaseWithAda();
        const write = `${fragment} = $1 where "users"."id" = $2 returning "users"."sessions_invalidated_stamp" as "c0"`;

        scriptAnswer(database, NEW_STAMP);

        const unrelated = await db().select('select "users"."email" as "c0" from "users"', []);
        const scripted = await db().select(write, ["value", 1]);
        const unscripted = await db().select(write, ["value", 1]);

        expect(unrelated).toEqual([{ c0: "ada@example.test" }]);
        expect(scripted).toEqual([{ c0: NEW_STAMP }]);
        expect(unscripted).not.toEqual([{ c0: NEW_STAMP }]);
    });

    test("nextUserReadWithStamp() replaces the held stamp in the next read of a user's row, and only in that read", async () =>
    {
        const database = databaseWithAda();
        const read = `select "users"."sessions_invalidated_stamp" as "c0" ${AuthStatementAnswers.USER_READ_BY_ID} = $1`;

        AuthStatementAnswers.nextUserReadWithStamp(database, NEW_STAMP);

        expect(await db().select(read, [1])).toEqual([{ c0: NEW_STAMP }]);
        expect(await db().select(read, [1])).toEqual([{ c0: TestUsersTable.STORED_STAMP }]);
    });

    test.each([
        ["userDeleted()", AuthStatementAnswers.USER_DELETE, AuthStatementAnswers.userDeleted],
        ["userRetired()", AuthStatementAnswers.USER_RETIREMENT, AuthStatementAnswers.userRetired],
    ])("%s answers the next removal of a user with the key given, once, as the row that was there", async (_method, fragment, scriptAnswer) =>
    {
        const database = databaseWithAda();
        const removal = `${fragment} where "users"."id" = $1 returning "users"."id" as "c0"`;

        scriptAnswer(database, 7);

        expect(await db().select(removal, [7])).toEqual([{ c0: 7 }]);
        expect(await db().select(removal, [7])).not.toEqual([{ c0: 7 }]);
    });

    test.each([
        ["resetLinkUsable()", AuthStatementAnswers.RESET_LINK_USE, AuthStatementAnswers.resetLinkUsable],
        ["magicLinkUsable()", AuthStatementAnswers.MAGIC_LINK_USE, AuthStatementAnswers.magicLinkUsable],
    ])("%s answers the next use of the link with the one row it deleted, and a second use with none", async (_method, fragment, scriptAnswer) =>
    {
        const database = databaseWithAda();
        const use = `${fragment} = $1 returning "id" as "c0"`;

        scriptAnswer(database);

        expect(await db().select(use, ["hash"])).toHaveLength(1);
        expect(await db().select(use, ["hash"])).toEqual([]);
    });
});
