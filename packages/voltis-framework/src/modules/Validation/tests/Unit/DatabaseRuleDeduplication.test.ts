import { afterEach, describe, expect, test } from "bun:test";

import { FakeRuleDatabase } from "#voltis/modules/Testing/Internal/Database/FakeRuleDatabase";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { v } from "#voltis/modules/Validation/Helpers/v";
import { accounts, teams } from "#voltis/modules/Testing/Internal/Database/ValidationRuleTestSchema";

/**
 * Within one validation run, an identical database check runs one
 * query and every caller shares its outcome: an array holding the same
 * id twice queries it once, and two fields carrying the same
 * `.unique(users.email)` share a query when their values match. A
 * check is identified by its rule kind, column, `ignore` value, `where`
 * expression and value — objects by identity — and the memo lasts
 * exactly one run.
 *
 * Every count here is the number of check statements the fake database
 * received.
 */

const TAKEN_EMAIL = "taken@example.com";
const FREE_EMAIL = "free@example.com";
const EXISTING_TEAM_ID = 7;
const MISSING_TEAM_ID = 8;

let database: FakeRuleDatabase;

afterEach(async () => {
    await database.release();
});

function bindDatabase(): FakeRuleDatabase
{
    database = FakeRuleDatabase.bind().holdValues(TAKEN_EMAIL, EXISTING_TEAM_ID, "__proto__", 0);

    return database;
}

function checkedValues(): readonly unknown[]
{
    return database.checks().map((check) => check.parameters[0]);
}

describe("identical database checks within one run", () => {
    describe("share one query", () => {
        test("two fields with the same check and the same value send one query, and both fail from its answer", async () => {
            bindDatabase();

            const result = await v.schema({
                email: v.string().unique(accounts.email),
                backupEmail: v.string().unique(accounts.email),
            }).validateWithoutThrow({ email: TAKEN_EMAIL, backupEmail: TAKEN_EMAIL });

            expect(checkedValues()).toEqual([TAKEN_EMAIL]);
            expect(result.success === false && result.errors.all()).toEqual({
                email: ["The email has already been taken."],
                backupEmail: ["The backup email has already been taken."],
            });
        });

        test("an array repeating an id queries each distinct id once, and fails only the positions of the missing one", async () => {
            bindDatabase();

            const result = await v.schema({
                teamIds: v.array(v.number().exists(teams.id)),
            }).validateWithoutThrow({ teamIds: [EXISTING_TEAM_ID, MISSING_TEAM_ID, EXISTING_TEAM_ID, MISSING_TEAM_ID] });

            expect(checkedValues()).toEqual([EXISTING_TEAM_ID, MISSING_TEAM_ID]);
            expect(result.success === false && result.errors.all()).toEqual({
                "teamIds.1": ["The selected team ids 1 is invalid."],
                "teamIds.3": ["The selected team ids 3 is invalid."],
            });
        });

        test("the checks of two nested schemas share a query", async () => {
            bindDatabase();

            await v.schema({
                owner: v.schema({ email: v.string().unique(accounts.email) }),
                contact: v.schema({ email: v.string().unique(accounts.email) }),
            }).validateWithoutThrow({ owner: { email: FREE_EMAIL }, contact: { email: FREE_EMAIL } });

            expect(checkedValues()).toEqual([FREE_EMAIL]);
        });

        test("the objects of an array share a query, and each object's field receives the shared outcome", async () => {
            bindDatabase();

            const result = await v.schema({
                members: v.array({ email: v.string().unique(accounts.email) }),
            }).validateWithoutThrow({ members: [{ email: TAKEN_EMAIL }, { email: TAKEN_EMAIL }, { email: TAKEN_EMAIL }] });

            expect(checkedValues()).toEqual([TAKEN_EMAIL]);
            expect(result.success === false && Object.keys(result.errors.all()).toSorted()).toEqual([
                "members.0.email",
                "members.1.email",
                "members.2.email",
            ]);
        });

        test("one where expression object shared by two fields is one check", async () => {
            bindDatabase();
            const liveAccounts = accounts.deletedAt.isNull();

            await v.schema({
                email: v.string().unique(accounts.email, { where: liveAccounts }),
                backupEmail: v.string().unique(accounts.email, { where: liveAccounts }),
            }).validateWithoutThrow({ email: FREE_EMAIL, backupEmail: FREE_EMAIL });

            expect(checkedValues()).toEqual([FREE_EMAIL]);
        });

        test("the same ignore value on two fields is one check", async () => {
            bindDatabase();

            await v.schema({
                email: v.string().unique(accounts.email, { ignore: 42 }),
                backupEmail: v.string().unique(accounts.email, { ignore: 42 }),
            }).validateWithoutThrow({ email: FREE_EMAIL, backupEmail: FREE_EMAIL });

            expect(database.checks()).toHaveLength(1);
        });
    });

    describe("a check differing in any part runs its own query", () => {
        test("a different value", async () => {
            bindDatabase();

            await v.schema({
                email: v.string().unique(accounts.email),
                backupEmail: v.string().unique(accounts.email),
            }).validateWithoutThrow({ email: TAKEN_EMAIL, backupEmail: FREE_EMAIL });

            expect(checkedValues()).toEqual([TAKEN_EMAIL, FREE_EMAIL]);
        });

        test("a different rule over the same column and value — a unique check never answers an exists check", async () => {
            bindDatabase();

            const result = await v.schema({
                email: v.string().unique(accounts.email),
                knownEmail: v.string().exists(accounts.email),
            }).validateWithoutThrow({ email: TAKEN_EMAIL, knownEmail: TAKEN_EMAIL });

            expect(database.checks()).toHaveLength(2);
            expect(result.success === false && result.errors.all()).toEqual({ email: ["The email has already been taken."] });
        });

        test("a different column holding the same value", async () => {
            bindDatabase();

            await v.schema({
                email: v.string().unique(accounts.email),
                login: v.string().unique(accounts.login),
            }).validateWithoutThrow({ email: FREE_EMAIL, login: FREE_EMAIL });

            expect(database.checks()).toHaveLength(2);
        });

        test("a different ignore value, and an ignore beside none", async () => {
            bindDatabase();

            await v.schema({
                first: v.string().unique(accounts.email, { ignore: 1 }),
                second: v.string().unique(accounts.email, { ignore: 2 }),
                third: v.string().unique(accounts.email),
            }).validateWithoutThrow({ first: FREE_EMAIL, second: FREE_EMAIL, third: FREE_EMAIL });

            expect(database.checks().map((check) => check.parameters)).toEqual([[FREE_EMAIL, 1], [FREE_EMAIL, 2], [FREE_EMAIL]]);
        });

        test("two where expressions built separately, even when they are equal — expressions compare by identity", async () => {
            bindDatabase();

            await v.schema({
                email: v.string().unique(accounts.email, { where: accounts.deletedAt.isNull() }),
                backupEmail: v.string().unique(accounts.email, { where: accounts.deletedAt.isNull() }),
            }).validateWithoutThrow({ email: FREE_EMAIL, backupEmail: FREE_EMAIL });

            expect(database.checks()).toHaveLength(2);
        });
    });

    describe("a shared check that fails", () => {
        test("runs one statement, and the run rejects with its error rather than failing either field", async () => {
            bindDatabase();
            const serverFailure = new QueryExecutionError(
                "canceling statement due to statement timeout",
                { sqlState: "57014", sql: "select exists (…)", parameterCount: 1 }
            );

            database.failChecksWith(serverFailure);

            let rejection: unknown = null;

            try
            {
                await v.schema({
                    teamIds: v.array(v.number().exists(teams.id)),
                }).validateWithoutThrow({ teamIds: [EXISTING_TEAM_ID, EXISTING_TEAM_ID] });
            }
            catch (thrown)
            {
                rejection = thrown;
            }

            expect(rejection).toBe(serverFailure);
            expect(database.checks()).toHaveLength(1);
        });
    });

    describe("the memo is keyed by value, safely", () => {
        test("'__proto__' and 'constructor' are ordinary values: each is queried once and answered by the database alone", async () => {
            bindDatabase();

            const result = await v.schema({
                first: v.string().unique(accounts.email),
                second: v.string().unique(accounts.email),
                third: v.string().unique(accounts.email),
            }).validateWithoutThrow({ first: "__proto__", second: "__proto__", third: "constructor" });

            // A memo on a plain object would see `constructor` as already
            // answered, from Object.prototype, and never ask.
            expect(checkedValues()).toEqual(["__proto__", "constructor"]);
            expect(result.success === false && result.errors.all()).toEqual({
                first: ["The first has already been taken."],
                second: ["The second has already been taken."],
            });
        });

        test("0 and -0 are one check — the database compares them as one integer", async () => {
            bindDatabase();

            const result = await v.schema({
                score: v.number().unique(accounts.score),
                otherScore: v.number().unique(accounts.score),
            }).validateWithoutThrow({ score: 0, otherScore: -0 });

            expect(database.checks()).toHaveLength(1);
            expect(result.success === false && Object.keys(result.errors.all()).toSorted()).toEqual(["otherScore", "score"]);
        });
    });

    describe("the memo lasts one run", () => {
        test("validating the same schema twice queries twice", async () => {
            bindDatabase();
            const schema = v.schema({ email: v.string().unique(accounts.email) });

            await schema.validateWithoutThrow({ email: FREE_EMAIL });
            await schema.validateWithoutThrow({ email: FREE_EMAIL });

            expect(checkedValues()).toEqual([FREE_EMAIL, FREE_EMAIL]);
        });

        test("two runs in flight together never share a check", async () => {
            bindDatabase();
            const schema = v.schema({ email: v.string().unique(accounts.email) });

            await Promise.all([
                schema.validateWithoutThrow({ email: FREE_EMAIL }),
                schema.validateWithoutThrow({ email: FREE_EMAIL }),
            ]);

            expect(database.checks()).toHaveLength(2);
        });
    });
});
