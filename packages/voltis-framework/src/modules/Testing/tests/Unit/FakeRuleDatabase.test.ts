import { afterEach, describe, expect, test } from "bun:test";

import { DatabaseNotConfiguredError } from "@voltis/modules/Database/Errors/DatabaseNotConfiguredError";
import { FakeRuleDatabase } from "@voltis/modules/Testing/Internal/Database/FakeRuleDatabase";
import { db } from "@voltis/modules/Database/Helpers/db";
import { hasGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import type { FakeRuleDatabaseOptions } from "@voltis/modules/Testing/Internal/Database/FakeRuleDatabase";

/**
 * The fake the database validation rules run against: it answers a
 * `select exists (…)` check from the values the test says the tables
 * hold, by the check's first bound value alone, and every other
 * statement with no rows — so a rule's assertions rest on the check it
 * sends, and the live tier owns what the database makes of the rest.
 */

const CHECK_TEXT = "select exists (select 1 from \"users\" where \"email\" = $1) as \"exists\"";

const boundDatabases: FakeRuleDatabase[] = [];

function bindDatabase(options: FakeRuleDatabaseOptions = {}): FakeRuleDatabase
{
    const database = FakeRuleDatabase.bind(options);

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

describe("FakeRuleDatabase", () => {
    describe("its answers", () => {
        test("a check whose first bound value is held finds a row, and one whose value is not finds none", async () => {
            bindDatabase().holdValues("taken@example.com");

            expect(await db().select(CHECK_TEXT, ["taken@example.com"])).toEqual([{ exists: true }]);
            expect(await db().select(CHECK_TEXT, ["free@example.com"])).toEqual([{ exists: false }]);
        });

        test("only the first bound value is judged: the rest of the check's condition is not evaluated", async () => {
            bindDatabase().holdValues("taken@example.com");

            const answer = await db().select(`${CHECK_TEXT} and "id" <> $2`, ["taken@example.com", 1]);

            expect(answer).toEqual([{ exists: true }]);
        });

        test("every statement that is not a check answers no rows", async () => {
            bindDatabase().holdValues("taken@example.com");

            expect(await db().select("select \"email\" from \"users\" where \"email\" = $1", ["taken@example.com"])).toEqual([]);
            expect(await db().statement("update \"users\" set \"email\" = $1", ["taken@example.com"])).toBe(0);
        });

        test("failChecksWith makes every later check reject with that error, and null restores the answers", async () => {
            const database = bindDatabase().holdValues("taken@example.com");
            const checkFailure = new Error("the check failed");

            database.failChecksWith(checkFailure);

            await expect(db().select(CHECK_TEXT, ["taken@example.com"])).rejects.toBe(checkFailure);
            expect(await db().select("select a non-check", [])).toEqual([]);

            database.failChecksWith(null);

            expect(await db().select(CHECK_TEXT, ["taken@example.com"])).toEqual([{ exists: true }]);
        });
    });

    describe("its connections", () => {
        test("primary is the default, and analytics is declared beside it", async () => {
            const database = bindDatabase();

            await db().select(CHECK_TEXT, ["a@example.com"]);
            await db("analytics").select(CHECK_TEXT, ["b@example.com"]);

            expect(database.checks().map((check) => check.connectionName)).toEqual(["primary", "analytics"]);
        });

        test("withReadReplica gives primary a replica, so a check reads on the replica side", async () => {
            const database = bindDatabase({ withReadReplica: true });

            await db().select(CHECK_TEXT, ["a@example.com"]);

            expect(database.checks().map((check) => check.side)).toEqual(["read"]);
        });

        test("a null defaultConnection declares no default, so db() alone is refused", () => {
            bindDatabase({ defaultConnection: null });

            expect(() => db()).toThrow(DatabaseNotConfiguredError);
        });
    });

    describe("what it records", () => {
        test("statements() lists every statement with its connection, side and open order, and checks() the checks alone", async () => {
            const database = bindDatabase();

            await db().select(CHECK_TEXT, ["a@example.com"]);
            await db().select("select a non-check", []);

            expect(database.statements().map((statement) => statement.text)).toEqual([CHECK_TEXT, "select a non-check"]);
            expect(database.checks()).toEqual([
                { connectionName: "primary", side: "write", connectionNumber: 1, text: CHECK_TEXT, parameters: ["a@example.com"] },
            ]);
        });
    });

    describe("binding", () => {
        test("bind() binds db() to the fake, and release() unbinds it, idempotently", async () => {
            const database = FakeRuleDatabase.bind();

            expect(db()).toBe(database.manager.connection());

            await database.release();
            await database.release();

            expect(hasGlobalDatabaseManager()).toBe(false);
        });
    });
});
