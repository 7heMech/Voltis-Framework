import { afterEach, describe, expect, test } from "bun:test";

import { DatabaseClosedError } from "#voltis/modules/Database/Errors/DatabaseClosedError";
import { DatabaseNotConfiguredError } from "#voltis/modules/Database/Errors/DatabaseNotConfiguredError";
import { FakeRuleDatabase } from "#voltis/modules/Testing/Internal/Database/FakeRuleDatabase";
import { GlobalServiceNotBoundError } from "#voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { UnknownConnectionError } from "#voltis/modules/Database/Errors/UnknownConnectionError";
import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";
import { alias } from "#voltis/modules/Database/Schema/Helpers/alias";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { db } from "#voltis/modules/Database/Helpers/db";
import { exists } from "#voltis/modules/Database/Query/Helpers/exists";
import { flushTestLogger, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { resetGlobalDatabaseManager } from "#voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { sql } from "#voltis/modules/Database/Query/Helpers/sql";
import { v } from "#voltis/modules/Validation/Helpers/v";
import {
    accounts,
    badges,
    ledgerEntries,
    reports,
    subscribers,
    teams,
    warehouseRows,
} from "#voltis/modules/Testing/Internal/Database/ValidationRuleTestSchema";
import type { FakeRuleDatabaseOptions } from "#voltis/modules/Testing/Internal/Database/FakeRuleDatabase";
import type { ValidationResult } from "#voltis/modules/Validation/ValidationResult";

/**
 * `.unique()` and `.exists()` against a fake-driver database bound to
 * the global slot, the way the rules reach it in an application: what
 * each check sends, where it runs, what it answers, and what it never
 * does — query a value the column cannot hold, read a replica, mark
 * the request sticky, or turn a failure into a field error.
 *
 * The fake answers a check from the values the test says the tables
 * hold, by the value being checked alone; what the database makes of
 * `ignore` and `where` is the live tier's to prove, and these cases pin
 * the statement they add.
 */

const TAKEN_EMAIL = "taken@example.com";
const FREE_EMAIL = "free@example.com";
const EXISTING_TEAM_ID = 7;
const MISSING_TEAM_ID = 8;

const EMAIL_CHECK_TEXT =
    "select exists (select \"accounts\".\"email\" as \"email\" from \"accounts\" where \"accounts\".\"email\" = $1) as \"c0\"";

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

let boundDatabases: FakeRuleDatabase[] = [];

afterEach(async () => {
    for (const database of boundDatabases)
    {
        await database.release();
    }

    boundDatabases = [];
    resetGlobalDatabaseManager();
});

function bindDatabase(options: FakeRuleDatabaseOptions = {}): FakeRuleDatabase
{
    const database = FakeRuleDatabase.bind(options).holdValues(TAKEN_EMAIL, EXISTING_TEAM_ID);

    boundDatabases.push(database);

    return database;
}

/** Any schema, as far as reading its error bag goes. */
type PayloadValidator = {
    validateWithoutThrow(data: unknown): Promise<ValidationResult<unknown>>;
};

async function errorsOf(schema: PayloadValidator, data: unknown): Promise<Readonly<Record<string, string[]>>>
{
    const result = await schema.validateWithoutThrow(data);

    if (result.success)
    {
        throw new Error(`expected the payload to fail validation, but it passed as ${JSON.stringify(result.data)}`);
    }

    return result.errors.all();
}

async function captureRejection(work: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await work();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected the validation run to reject, but it settled");
}

describe("the database validation rules", () => {
    describe("the check query", () => {
        test("unique() runs one query on the primary's write side, selecting the checked column alone", async () => {
            const database = bindDatabase();

            await v.schema({ email: v.string().unique(accounts.email) }).validateWithoutThrow({ email: FREE_EMAIL });

            // `accounts` also carries an encrypted column: a bare
            // select would list it, and the check names nothing else.
            expect(database.statements()).toEqual([
                { connectionName: "primary", side: "write", connectionNumber: 1, text: EMAIL_CHECK_TEXT, parameters: [FREE_EMAIL] },
            ]);
            expect(database.statements()[0]!.text).not.toContain("secret");
        });

        test("exists() on an integer key binds the number as the field typed it", async () => {
            const database = bindDatabase();

            await v.schema({ teamId: v.number().exists(teams.id) }).validateWithoutThrow({ teamId: EXISTING_TEAM_ID });

            expect(database.checks()).toEqual([{
                connectionName: "primary",
                side: "write",
                connectionNumber: 1,
                text: "select exists (select \"teams\".\"id\" as \"id\" from \"teams\" where \"teams\".\"id\" = $1) as \"c0\"",
                parameters: [EXISTING_TEAM_ID],
            }]);
        });

        test("a configured replica never answers a check — it could pass a value the primary already holds", async () => {
            const database = bindDatabase({ withReadReplica: true });

            await v.schema({
                email: v.string().unique(accounts.email),
                teamId: v.number().exists(teams.id),
            }).validateWithoutThrow({ email: FREE_EMAIL, teamId: EXISTING_TEAM_ID });

            expect(database.checks().map((check) => check.side)).toEqual(["write", "write"]);
            expect(database.statements().filter((statement) => statement.side === "read")).toEqual([]);
        });

        test("a table's connection option chooses the connection the check runs on", async () => {
            const database = bindDatabase();

            await v.schema({ title: v.string().unique(reports.title) }).validateWithoutThrow({ title: "Quarterly" });

            expect(database.checks().map((check) => [check.connectionName, check.side])).toEqual([["analytics", "write"]]);
        });

        test("the connection is found when a value is validated, never when the chain is built", async () => {
            // Built with nothing bound: building queries nothing.
            const schema = v.schema({ email: v.string().unique(accounts.email) });

            const firstDatabase = bindDatabase();
            await schema.validateWithoutThrow({ email: FREE_EMAIL });
            await firstDatabase.release();

            // The same chain, a later binding: the check follows it.
            const secondDatabase = bindDatabase();
            await schema.validateWithoutThrow({ email: FREE_EMAIL });

            expect(firstDatabase.checks()).toHaveLength(1);
            expect(secondDatabase.checks()).toHaveLength(1);
        });

        test("ignore adds the primary key's inequality, bound after the value", async () => {
            const database = bindDatabase();

            await v.schema({ email: v.string().unique(accounts.email, { ignore: 42 }) }).validateWithoutThrow({ email: FREE_EMAIL });

            expect(database.checks().map((check) => [check.text, check.parameters])).toEqual([[
                "select exists (select \"accounts\".\"email\" as \"email\" from \"accounts\" " +
                "where \"accounts\".\"email\" = $1 and \"accounts\".\"id\" <> $2) as \"c0\"",
                [FREE_EMAIL, 42],
            ]]);
        });

        test("ignore binds each key kind as declared: a serial key's number, a bigint-read key's bigint", async () => {
            const database = bindDatabase();

            await v.schema({
                code: v.string().unique(badges.code, { ignore: 3 }),
                reference: v.string().unique(ledgerEntries.reference, { ignore: 9_007_199_254_740_993n }),
            }).validateWithoutThrow({ code: "GOLD", reference: "R-1" });

            expect(database.checks().map((check) => check.parameters)).toEqual([["GOLD", 3], ["R-1", 9_007_199_254_740_993n]]);
        });

        test("where is ANDed in after the value and the ignore, and its own binds continue the numbering", async () => {
            const database = bindDatabase();

            await v.schema({
                email: v.string().unique(accounts.email, { ignore: 42, where: accounts.status.eq("active") }),
            }).validateWithoutThrow({ email: FREE_EMAIL });

            expect(database.checks().map((check) => [check.text, check.parameters])).toEqual([[
                "select exists (select \"accounts\".\"email\" as \"email\" from \"accounts\" " +
                "where \"accounts\".\"email\" = $1 and \"accounts\".\"id\" <> $2 and \"accounts\".\"status\" = $3) as \"c0\"",
                [FREE_EMAIL, 42, "active"],
            ]]);
        });

        test("a soft-delete scope is spliced as the where expression builds it", async () => {
            const database = bindDatabase();

            await v.schema({ email: v.string().unique(accounts.email, { where: accounts.deletedAt.isNull() }) }).validateWithoutThrow({ email: FREE_EMAIL });

            expect(database.checks()[0]!.text).toBe(
                "select exists (select \"accounts\".\"email\" as \"email\" from \"accounts\" " +
                "where \"accounts\".\"email\" = $1 and \"accounts\".\"deleted_at\" is null) as \"c0\""
            );
        });

        test("unique() over a table with the softDeletes option counts its retired rows too, as the table's unique index does", async () => {
            const database = bindDatabase();

            await v.schema({ email: v.string().unique(subscribers.email) }).validateWithoutThrow({ email: FREE_EMAIL });

            expect(database.checks().map((check) => check.text)).toEqual([
                "select exists (select \"subscribers\".\"email\" as \"email\" from \"subscribers\" where \"subscribers\".\"email\" = $1) as \"c0\"",
            ]);
        });

        test("exists() over the same table keeps the read filter: a retired row is gone, so it names nothing that exists", async () => {
            const database = bindDatabase();

            await v.schema({ email: v.string().exists(subscribers.email) }).validateWithoutThrow({ email: FREE_EMAIL });

            expect(database.checks().map((check) => check.text)).toEqual([
                "select exists (select \"subscribers\".\"email\" as \"email\" from \"subscribers\" " +
                "where \"subscribers\".\"email\" = $1 and \"subscribers\".\"deleted_at\" is null) as \"c0\"",
            ]);
        });

        test("a rule's where narrows either check, and the read filter still follows the rule", async () => {
            const database = bindDatabase();

            await v.schema({
                taken: v.string().unique(subscribers.email, { where: subscribers.status.eq("active") }),
                known: v.string().exists(subscribers.email, { where: subscribers.status.eq("active") }),
            }).validateWithoutThrow({ taken: FREE_EMAIL, known: FREE_EMAIL });

            expect(database.checks().map((check) => [check.text, check.parameters])).toEqual([
                [
                    "select exists (select \"subscribers\".\"email\" as \"email\" from \"subscribers\" " +
                    "where \"subscribers\".\"email\" = $1 and \"subscribers\".\"status\" = $2) as \"c0\"",
                    [FREE_EMAIL, "active"],
                ],
                [
                    "select exists (select \"subscribers\".\"email\" as \"email\" from \"subscribers\" " +
                    "where \"subscribers\".\"email\" = $1 and \"subscribers\".\"status\" = $2 and \"subscribers\".\"deleted_at\" is null) as \"c0\"",
                    [FREE_EMAIL, "active"],
                ],
            ]);
        });

        test("a correlated subquery over the checked table passes the where check, reporting only its outer alias", async () => {
            const database = bindDatabase();
            const liveTeam = exists(builders.from(teams).where(teams.id.eq(accounts.teamId)).where(teams.archivedAt.isNull()));

            await v.schema({ email: v.string().exists(accounts.email, { where: liveTeam }) }).validateWithoutThrow({ email: TAKEN_EMAIL });

            expect(database.checks()[0]!.text).toBe(
                "select exists (select \"accounts\".\"email\" as \"email\" from \"accounts\" where \"accounts\".\"email\" = $1 and exists (" +
                "select \"teams\".\"id\" as \"id\", \"teams\".\"name\" as \"name\", \"teams\".\"archived_at\" as \"archivedAt\" from \"teams\" " +
                "where \"teams\".\"id\" = \"accounts\".\"team_id\" and \"teams\".\"archived_at\" is null)) as \"c0\""
            );
        });

        test("a sql fragment over the checked table's own columns passes, and is spliced as written in its own parentheses", async () => {
            const database = bindDatabase();

            await v.schema({
                email: v.string().unique(accounts.email, { where: sql<boolean>`${accounts.deletedAt} is null` }),
            }).validateWithoutThrow({ email: FREE_EMAIL });

            expect(database.checks()[0]!.text).toBe(
                "select exists (select \"accounts\".\"email\" as \"email\" from \"accounts\" " +
                "where \"accounts\".\"email\" = $1 and (\"accounts\".\"deleted_at\" is null)) as \"c0\""
            );
        });

        test("a column reached through alias() is checked under its alias, with a where over the same alias", async () => {
            const database = bindDatabase();
            const liveAccounts = alias(accounts, "live_accounts");

            await v.schema({
                email: v.string().unique(liveAccounts.email, { where: liveAccounts.deletedAt.isNull() }),
            }).validateWithoutThrow({ email: FREE_EMAIL });

            expect(database.checks()[0]!.text).toBe(
                "select exists (select \"live_accounts\".\"email\" as \"email\" from \"accounts\" as \"live_accounts\" " +
                "where \"live_accounts\".\"email\" = $1 and \"live_accounts\".\"deleted_at\" is null) as \"c0\""
            );
        });
    });

    describe("outcomes and messages", () => {
        test("unique() fails a value a row already holds, and passes one no row holds", async () => {
            bindDatabase();
            const schema = v.schema({ email: v.string().unique(accounts.email) });

            expect(await errorsOf(schema, { email: TAKEN_EMAIL })).toEqual({ email: ["The email has already been taken."] });
            expect(await schema.validateWithoutThrow({ email: FREE_EMAIL })).toEqual({ success: true, data: { email: FREE_EMAIL } });
        });

        test("exists() passes a value a row holds, and fails one no row holds", async () => {
            bindDatabase();
            const schema = v.schema({ teamId: v.number().exists(teams.id) });

            expect(await schema.validateWithoutThrow({ teamId: EXISTING_TEAM_ID })).toEqual({ success: true, data: { teamId: EXISTING_TEAM_ID } });
            expect(await errorsOf(schema, { teamId: MISSING_TEAM_ID })).toEqual({ teamId: ["The selected team id is invalid."] });
        });

        test("the attribute names a caller supplies reach both messages", async () => {
            bindDatabase();
            const schema = v.schema({ email: v.string().unique(accounts.email), teamId: v.number().exists(teams.id) });

            const result = await schema.runWithMessages(
                { email: TAKEN_EMAIL, teamId: MISSING_TEAM_ID },
                {},
                { email: "email address", teamId: "team" },
                null
            );

            expect(result.success).toBe(false);
            expect(result.success === false && result.errors.all()).toEqual({
                email: ["The email address has already been taken."],
                teamId: ["The selected team is invalid."],
            });
        });

        test("messages() overrides each rule by its own key: <field>.unique, <field>.exists and <field>.type", async () => {
            const database = bindDatabase();
            const schema = v.schema({
                email: v.string().unique(accounts.email),
                teamId: v.number().exists(teams.id),
                score: v.number().unique(accounts.score),
            });

            const result = await schema.runWithMessages(
                { email: TAKEN_EMAIL, teamId: MISSING_TEAM_ID, score: 40_000 },
                {
                    "email.unique": "That address is already registered.",
                    "teamId.exists": "Choose a team that exists.",
                    "score.type": "A score must fit in a smallint.",
                },
                {},
                null
            );

            expect(result.success === false && result.errors.all()).toEqual({
                email: ["That address is already registered."],
                teamId: ["Choose a team that exists."],
                score: ["A score must fit in a smallint."],
            });
            expect(database.checks()).toHaveLength(2);
        });

        test(".message() after the rule overrides the database rule's message, never the value check pushed before it", async () => {
            bindDatabase();
            // Built to let a NUL through, which the field refuses by default
            // before any rule, so the rule's own value check is what refuses it.
            const schema = v.schema({ email: v.string({ allowNulCharacter: true }).unique(accounts.email).message("Pick another :attribute.") });

            expect(await errorsOf(schema, { email: TAKEN_EMAIL })).toEqual({ email: ["Pick another email."] });
            expect(await errorsOf(schema, { email: "a\u0000b" })).toEqual({ email: ["The email is invalid."] });
        });

        test("an array's .unique() and its elements' .unique() are addressed apart: <array>.unique and <array>.*.unique", async () => {
            bindDatabase();
            const schema = v.schema({ emails: v.array(v.string().unique(accounts.email)).unique() });
            const messages = {
                "emails.unique": "List each address once.",
                "emails.*.unique": "That address is already registered.",
            };

            // An element the database already holds fails at its own path…
            const elementResult = await schema.runWithMessages({ emails: [TAKEN_EMAIL] }, messages, {}, null);

            // …while a repeated element the database does not hold fails
            // the array's distinctness, which runs once every element passes.
            const arrayResult = await schema.runWithMessages({ emails: [FREE_EMAIL, FREE_EMAIL] }, messages, {}, null);

            expect(elementResult.success === false && elementResult.errors.all()).toEqual({ "emails.0": ["That address is already registered."] });
            expect(arrayResult.success === false && arrayResult.errors.all()).toEqual({ emails: ["List each address once."] });
        });
    });

    describe("the value check runs first, and a value the column cannot hold is never queried", () => {
        test.each([
            // A NUL reaches the value check only through a field that lets it
            // through, since a string field refuses one by default before any rule.
            ["text", () => v.string({ allowNulCharacter: true }).unique(accounts.email), "a\u0000b"],
            ["text, a lone surrogate", () => v.string().unique(accounts.email), "\uD800"],
            ["varchar", () => v.string().unique(accounts.handle), "cut \uD83D"],
            ["citext", () => v.string({ allowNulCharacter: true }).unique(accounts.login), "\u0000"],
            ["uuid", () => v.string().exists(accounts.externalId), "not-a-uuid"],
            ["uuid, an unmatched brace", () => v.string().exists(accounts.externalId), "{a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"],
            ["a plain bigint", () => v.string().exists(accounts.legacyNumber), "9223372036854775808"],
            ["a plain bigint, a signed spelling", () => v.string().exists(accounts.legacyNumber), "+1"],
            // The million-character cases raise the string ceiling with
            // maxBytes, so the value check, not the ceiling, refuses them.
            ["a plain bigint, a million digits", () => v.string({ maxBytes: 2_000_000 }).exists(accounts.legacyNumber), "9".repeat(1_000_000)],
            ["a plain bigserial, a million digits below zero", () => v.string({ maxBytes: 2_000_000 }).unique(accounts.sequenceNumber), `-${"9".repeat(1_000_000)}`],
            ["a plain bigserial", () => v.string().unique(accounts.sequenceNumber), "-9223372036854775809"],
            ["smallint, one past the top", () => v.number().unique(accounts.score), 32_768],
            ["smallint, one past the bottom", () => v.number().unique(accounts.score), -32_769],
            ["smallint, a fraction", () => v.number().unique(accounts.score), 1.5],
            ["integer, one past the top", () => v.number().unique(accounts.rank), 2_147_483_648],
            ["integer, infinity", () => v.number().unique(accounts.rank), Number.POSITIVE_INFINITY],
            ["serial, one past the top", () => v.number().exists(badges.id), 2_147_483_648],
            ["an int8 key read as numbers, 2**53", () => v.number().exists(teams.id), 2 ** 53],
            ["an int8 key read as numbers, negative infinity", () => v.number().exists(teams.id), Number.NEGATIVE_INFINITY],
            ["a foreign id, a fraction", () => v.number().unique(accounts.teamId), 0.1 + 0.2],
        ])("%s: the field fails under the value check alone, and nothing is sent", async (_label, buildField, badValue) => {
            const database = bindDatabase();

            expect(await errorsOf(v.schema({ value: buildField() }), { value: badValue })).toEqual({ value: ["The value is invalid."] });
            expect(database.statements()).toEqual([]);
        });

        test("a string over the framework's string ceiling is refused by the ceiling before the value check, and nothing is sent", async () => {
            const database = bindDatabase();

            expect(await errorsOf(v.schema({ value: v.string().unique(accounts.email) }), { value: "x".repeat(70_000) }))
                .toEqual({ value: ["The value field cannot be longer than 65536 characters."] });
            expect(database.statements()).toEqual([]);
        });

        describe("a field chaining several database rules keeps one value check", () => {
            // 40 000 fits an int8 key (teams.id) but not a smallint (accounts.score).
            const FITS_INT8_NOT_INT2 = 40_000;

            test("a value neither column can hold fails the field once, and nothing is sent", async () => {
                const database = bindDatabase();

                const errors = await errorsOf(v.schema({ value: v.number().exists(teams.id).unique(accounts.teamId) }), { value: 1.5 });

                expect(errors).toEqual({ value: ["The value is invalid."] });
                expect(database.statements()).toEqual([]);
            });

            test("a value one column can hold and the other cannot fails once — and only the column that can hold it is queried", async () => {
                const database = bindDatabase().holdValues(FITS_INT8_NOT_INT2);

                const errors = await errorsOf(v.schema({ value: v.number().exists(teams.id).unique(accounts.score) }), { value: FITS_INT8_NOT_INT2 });

                expect(errors).toEqual({ value: ["The value is invalid."] });
                expect(database.checks().map((check) => [check.text.includes("from \"teams\""), check.parameters])).toEqual([[true, [FITS_INT8_NOT_INT2]]]);
            });

            test("a string field's value neither column can hold fails once, and nothing is sent", async () => {
                const database = bindDatabase();
                const valueWithNul = "a\u0000b";

                expect(valueWithNul.charCodeAt(1)).toBe(0);

                const errors = await errorsOf(
                    v.schema({ value: v.string({ allowNulCharacter: true }).exists(accounts.email).unique(accounts.externalId) }),
                    { value: valueWithNul }
                );

                expect(errors).toEqual({ value: ["The value is invalid."] });
                expect(database.statements()).toEqual([]);
            });

            test("the one check keeps the first rule's place and bail: .bail() before the first rule stops the chain there", async () => {
                const database = bindDatabase().holdValues(FITS_INT8_NOT_INT2);

                const errors = await errorsOf(v.schema({ value: v.number().bail().exists(teams.id).unique(accounts.score) }), { value: FITS_INT8_NOT_INT2 });

                expect(errors).toEqual({ value: ["The value is invalid."] });
                expect(database.statements()).toEqual([]);
            });

            test("a when() branch adding a rule widens the branch's copy of the check only — the field outside the branch never checks the branch's column", async () => {
                bindDatabase().holdValues(FITS_INT8_NOT_INT2);

                const schema = v.schema({
                    strict: v.boolean(),
                    value: v.number().exists(teams.id).when("strict", {
                        is: true,
                        then: function(field) { return field.unique(accounts.score); },
                    }),
                });

                const outsideBefore = await schema.validateWithoutThrow({ strict: false, value: FITS_INT8_NOT_INT2 });
                const insideBranch = await schema.validateWithoutThrow({ strict: true, value: FITS_INT8_NOT_INT2 });
                const outsideAfter = await schema.validateWithoutThrow({ strict: false, value: FITS_INT8_NOT_INT2 });

                expect(outsideBefore.success).toBe(true);
                expect(insideBranch.success === false && insideBranch.errors.all()).toEqual({ value: ["The value is invalid."] });
                expect(outsideAfter.success).toBe(true);
            });
        });

        test("with .bail() before the rule the value check stops the chain, with the same one message", async () => {
            const database = bindDatabase();

            expect(await errorsOf(v.schema({ score: v.number().bail().unique(accounts.score) }), { score: 32_768 })).toEqual({ score: ["The score is invalid."] });
            expect(database.statements()).toEqual([]);
        });

        test("Regression: in a bail().integer().exists() chain an integer past the safe range stops at integer(), with its safe-range message — the value check never runs, and nothing is sent", async () => {
            const database = bindDatabase();

            expect(await errorsOf(v.schema({ teamId: v.number().bail().integer().exists(teams.id) }), { teamId: 2 ** 53 }))
                .toEqual({ teamId: ["Must be an integer between -9007199254740991 and 9007199254740991."] });
            expect(database.statements()).toEqual([]);
        });

        test.each([
            ["the top of smallint", () => v.number().unique(accounts.score), 32_767],
            ["the bottom of integer", () => v.number().unique(accounts.rank), -2_147_483_648],
            ["the top of a plain bigint", () => v.string().exists(accounts.legacyNumber), "9223372036854775807"],
            // The long cases raise the string ceiling with maxBytes, so they reach the query.
            ["a plain bigint behind a million leading zeros", () => v.string({ maxBytes: 2_000_000 }).exists(accounts.legacyNumber), `${"0".repeat(1_000_000)}7`],
            ["a braced upper-case uuid", () => v.string().exists(accounts.externalId), "{A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11}"],
            ["an emoji in citext", () => v.string().unique(accounts.login), "\u{1F642}"],
            ["the empty string", () => v.string().unique(accounts.email), ""],
            ["a very long string", () => v.string({ maxBytes: 2_000_000 }).unique(accounts.email), "x".repeat(100_000)],
            ["a negative id", () => v.number().exists(teams.id), -42],
            ["the largest safe integer on an int8 key", () => v.number().exists(teams.id), Number.MAX_SAFE_INTEGER],
        ])("%s is inside the domain: it is queried, bound exactly as given", async (_label, buildField, edgeValue) => {
            const database = bindDatabase();

            await v.schema({ value: buildField() }).validateWithoutThrow({ value: edgeValue });

            expect(database.checks().map((check) => check.parameters)).toEqual([[edgeValue]]);
        });
    });

    describe("when the rules run", () => {
        test(".bail() before an earlier rule means a failed rule sends no query", async () => {
            const database = bindDatabase();

            const errors = await errorsOf(v.schema({ email: v.string().bail().email().unique(accounts.email) }), { email: "not-an-email" });

            expect(errors).toEqual({ email: ["Must be a valid email address."] });
            expect(database.statements()).toEqual([]);
        });

        test("without .bail(), rules after a failed one still run — the database rule still queries", async () => {
            const database = bindDatabase();

            const errors = await errorsOf(v.schema({ email: v.string().email().unique(accounts.email) }), { email: "not-an-email" });

            expect(errors).toEqual({ email: ["Must be a valid email address."] });
            expect(database.checks()).toHaveLength(1);
        });

        test("an absent optional field and a null on a nullable field skip the check", async () => {
            const database = bindDatabase();

            const schema = v.schema({
                backupEmail: v.string().optional().unique(accounts.email),
                teamId: v.number().nullable().exists(teams.id),
            });

            expect((await schema.validateWithoutThrow({ teamId: null })).success).toBe(true);
            expect(database.statements()).toEqual([]);
        });

        test("a default is checked like a supplied value", async () => {
            const database = bindDatabase();

            const result = await v.schema({ email: v.string().default(TAKEN_EMAIL).unique(accounts.email) }).validateWithoutThrow({});

            expect(result.success === false && result.errors.all()).toEqual({ email: ["The email has already been taken."] });
            expect(database.checks().map((check) => check.parameters)).toEqual([[TAKEN_EMAIL]]);
        });

        test("a value of the wrong type fails the field's type check and is never queried", async () => {
            const database = bindDatabase();

            const errors = await errorsOf(v.schema({ email: v.string().unique(accounts.email) }), { email: 42 });

            expect(errors).toEqual({ email: ["The email field must be a string."] });
            expect(database.statements()).toEqual([]);
        });

        test("a combining mark is sent as written — never normalised to its precomposed form", async () => {
            const database = bindDatabase();
            const decomposed = "cafe\u0301";

            expect(decomposed.length).toBe(5);
            expect(decomposed.normalize("NFC")).not.toBe(decomposed);

            await v.schema({ email: v.string().unique(accounts.email) }).validateWithoutThrow({ email: decomposed });

            expect(database.checks().map((check) => check.parameters)).toEqual([[decomposed]]);
        });

        test("an array longer than its .max(n) is refused before any element is checked — nothing is sent", async () => {
            const database = bindDatabase();

            const errors = await errorsOf(v.schema({ teamIds: v.array(v.number().exists(teams.id)).max(2) }), { teamIds: [7, 8, 9] });

            expect(errors).toEqual({ teamIds: ["Must have no more than 2 items."] });
            expect(database.statements()).toEqual([]);
        });

        test("NaN never reaches a check — the number field's own type check refuses it first", async () => {
            const database = bindDatabase();

            const errors = await errorsOf(v.schema({ teamId: v.number().exists(teams.id) }), { teamId: Number.NaN });

            expect(errors).toEqual({ teamId: ["The team id field must be a number."] });
            expect(database.statements()).toEqual([]);
        });
    });

    describe("failures propagate — they never become a field error", () => {
        test("a value error the server still returns rejects the run with that same error — it has already aborted any transaction", async () => {
            // The value check keeps such values away from the server; one
            // that arrives anyway is never recast as the user's input.
            const database = bindDatabase();
            const serverFailure = new QueryExecutionError(
                "invalid input syntax for type uuid: \"not-a-uuid\"",
                { sqlState: "22P02", sql: EMAIL_CHECK_TEXT, parameterCount: 1 }
            );

            database.failChecksWith(serverFailure);
            const schema = v.schema({ email: v.string().unique(accounts.email) });

            expect(await captureRejection(() => schema.validateWithoutThrow({ email: FREE_EMAIL }))).toBe(serverFailure);

            // The throwing entry point rethrows it too, never as a ValidationException.
            const thrown = await captureRejection(() => schema.validate({ email: FREE_EMAIL }));

            expect(thrown).toBe(serverFailure);
            expect(thrown).not.toBeInstanceOf(ValidationException);
        });

        test("with no database bound the run rejects with the not-bound error naming db()", async () => {
            const rejection = await captureRejection(() => v.schema({ email: v.string().unique(accounts.email) }).validateWithoutThrow({ email: FREE_EMAIL }));

            expect(rejection).toBeInstanceOf(GlobalServiceNotBoundError);
            expect((rejection as Error).message).toContain("db()");
        });

        test("with no default connection, a table that names none rejects with DatabaseNotConfiguredError", async () => {
            bindDatabase({ defaultConnection: null });

            const rejection = await captureRejection(() => v.schema({ email: v.string().unique(accounts.email) }).validateWithoutThrow({ email: FREE_EMAIL }));

            expect(rejection).toBeInstanceOf(DatabaseNotConfiguredError);
        });

        test("with no default connection, a table that names its own connection is still checked", async () => {
            const database = bindDatabase({ defaultConnection: null });

            await v.schema({ title: v.string().unique(reports.title) }).validateWithoutThrow({ title: "Quarterly" });

            expect(database.checks().map((check) => check.connectionName)).toEqual(["analytics"]);
        });

        test("a table naming a connection the config does not declare rejects with UnknownConnectionError", async () => {
            bindDatabase();

            const rejection = await captureRejection(() => v.schema({ sku: v.string().unique(warehouseRows.sku) }).validateWithoutThrow({ sku: "A-1" }));

            expect(rejection).toBeInstanceOf(UnknownConnectionError);
            expect((rejection as Error).message).toContain("'warehouse'");
        });

        test("after the database layer shuts down the run rejects with DatabaseClosedError", async () => {
            const database = bindDatabase();

            await database.manager.shutdown();

            const rejection = await captureRejection(() => v.schema({ email: v.string().unique(accounts.email) }).validateWithoutThrow({ email: FREE_EMAIL }));

            expect(rejection).toBeInstanceOf(DatabaseClosedError);
        });

        test("a connection that cannot be opened rejects the run with the connect failure itself", async () => {
            const database = bindDatabase();
            const connectFailure = new Error("connect ECONNREFUSED 127.0.0.1:5432");

            database.driver.scriptConnectFailure(connectFailure);

            const rejection = await captureRejection(() => v.schema({ email: v.string().unique(accounts.email) }).validateWithoutThrow({ email: FREE_EMAIL }));

            expect(rejection).toBe(connectFailure);
        });
    });

    describe("routing inside an invocation", () => {
        test("a check never marks the invocation sticky — a later plain read still goes to the replica", async () => {
            const database = bindDatabase({ withReadReplica: true });

            await runInTestRequestScope(async () => {
                await v.schema({ email: v.string().unique(accounts.email) }).validateWithoutThrow({ email: FREE_EMAIL });
                await db().from(accounts).select(accounts.email).get();
            });

            expect(database.statements().map((statement) => [statement.side, statement.text.startsWith("select exists")])).toEqual([
                ["write", true],
                ["read", false],
            ]);
        });

        test("inside a transaction the check joins the transaction's session, between its begin and its commit", async () => {
            const database = bindDatabase({ withReadReplica: true });

            await db().transaction(async () => {
                await v.schema({ email: v.string().unique(accounts.email) }).validateWithoutThrow({ email: FREE_EMAIL });
            });

            expect(database.statements().map((statement) => [statement.connectionNumber, statement.side, statement.text])).toEqual([
                [1, "write", "begin"],
                [1, "write", EMAIL_CHECK_TEXT],
                [1, "write", "commit"],
            ]);
        });

        test("inside a read-side transaction the check joins it on the replica, and the router warns of the override", async () => {
            const database = bindDatabase({ withReadReplica: true });
            const capturedLogs = installCapturingLogger();

            try
            {
                await db().read.transaction(async () => {
                    await v.schema({ email: v.string().unique(accounts.email) }).validateWithoutThrow({ email: FREE_EMAIL });
                }, { readOnly: true });

                await flushTestLogger();

                expect(database.statements().map((statement) => [statement.side, statement.text])).toEqual([
                    ["read", "begin read only"],
                    ["read", EMAIL_CHECK_TEXT],
                    ["read", "commit"],
                ]);

                const overrideWarnings = capturedLogs.transport.records().filter((record) =>
                    record.level === LogLevel.WARN && record.channel === "Database" && record.message.includes("joined the transaction instead"));

                expect(overrideWarnings).toHaveLength(1);
                expect(overrideWarnings[0]!.message).toContain("'write'-pinned statement");
            }
            finally
            {
                capturedLogs.restore();
            }
        });
    });
});
