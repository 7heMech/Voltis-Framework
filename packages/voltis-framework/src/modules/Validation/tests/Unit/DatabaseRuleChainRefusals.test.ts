import { afterEach, describe, expect, test } from "bun:test";

import { FakeRuleDatabase } from "#voltis/modules/Testing/Internal/Database/FakeRuleDatabase";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { alias } from "#voltis/modules/Database/Schema/Helpers/alias";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { sql } from "#voltis/modules/Database/Query/Helpers/sql";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { v } from "#voltis/modules/Validation/Helpers/v";
import { valuesSource } from "#voltis/modules/Database/Schema/Helpers/valuesSource";
import {
    accounts,
    auditEntries,
    badges,
    devices,
    ledgerEntries,
    memberships,
    teams,
} from "#voltis/modules/Testing/Internal/Database/ValidationRuleTestSchema";

/**
 * Misuse of `.unique()` / `.exists()` fails loud when the chain is
 * built, with `QueryBuildError`, as a column or option the rule cannot
 * check — never later, while a value is being validated, where it
 * would read as the user's fault. The types refuse most of these
 * already; each case here is the refusal for a value forced past them,
 * or for what the types cannot express (a table without a
 * single-column key, an `ignore` outside the key's domain).
 *
 * Every case pins the refusal's own message, so a case can never pass
 * because an earlier check refused for another reason.
 */

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

const STRING_FIELD_ACCEPTS = "a string field checks a text, varchar, citext or uuid column, or a plain bigint()";
const NUMBER_FIELD_ACCEPTS = "a number field checks smallint(), integer(), serial(), or an int8 read with asNumber()";

const UNOWNED_COLUMN_REASON =
    "it checks a column of a table() declaration, such as users.email; a named-query, CTE or values-source " +
    "column has no declaration, and a column built by another installed copy of the framework is unknown to this one";

/** Runs a chain call that must refuse, and hands back its `QueryBuildError`. */
function captureChainRefusal(buildChain: () => unknown): QueryBuildError
{
    let refusal: unknown = null;

    try
    {
        buildChain();
    }
    catch (thrown)
    {
        refusal = thrown;
    }

    expect(refusal).toBeInstanceOf(QueryBuildError);

    return refusal as QueryBuildError;
}

function problemOf(refusal: QueryBuildError): string
{
    return refusal.message.replace("The query cannot be built: ", "");
}

let database: FakeRuleDatabase | null = null;

afterEach(async () => {
    await database?.release();
    database = null;
});

describe("database rule chain refusals", () => {
    describe("a column no table() declaration built", () => {
        test("a named query's column names the column it could not place, for both rules", () => {
            const recent = builders.from(accounts).select(accounts.email).as("recent");

            expect(problemOf(captureChainRefusal(() => v.string().unique(recent.email as never)))).toBe(
                `unique() cannot find the table declaration 'recent.email' belongs to — ${UNOWNED_COLUMN_REASON}`
            );
            expect(problemOf(captureChainRefusal(() => v.string().exists(recent.email as never)))).toBe(
                `exists() cannot find the table declaration 'recent.email' belongs to — ${UNOWNED_COLUMN_REASON}`
            );
        });

        test("a values source's column is refused the same way", () => {
            const incoming = valuesSource("incoming", { email: text() }, [{ email: "a@example.com" }]);

            expect(problemOf(captureChainRefusal(() => v.string().unique(incoming.email as never)))).toBe(
                `unique() cannot find the table declaration 'incoming.email' belongs to — ${UNOWNED_COLUMN_REASON}`
            );
        });

        test("a column-shaped value no declaration of this framework copy built is refused by the column it names", () => {
            // The shape of a column from another installed copy of the
            // framework: every field right, but unknown to this copy's
            // registry of declared columns.
            const foreignColumn = { $table: "accounts", $column: "email", $state: { type: "" }, $family: "text", $sqlType: "text" };

            expect(problemOf(captureChainRefusal(() => v.string().unique(foreignColumn as never)))).toBe(
                `unique() cannot find the table declaration 'accounts.email' belongs to — ${UNOWNED_COLUMN_REASON}`
            );
        });

        test.each([
            ["an expression over a column", () => accounts.email.lower(), "an expression"],
            ["the table itself rather than one of its columns", () => accounts, "an object"],
            ["a column name as a string", () => "accounts.email", "a string"],
            ["null", () => null, "null"],
            ["undefined", () => undefined, "undefined"],
            ["a number", () => 7, "a number"],
        ])("%s is refused by kind", (_label, makeColumn, receivedKind) => {
            expect(problemOf(captureChainRefusal(() => v.string().unique(makeColumn() as never)))).toBe(
                `unique() checks a column of a table() declaration, such as users.email — received ${receivedKind}`
            );
        });
    });

    describe("a column the field cannot compare with", () => {
        test("an encrypted column is refused on either field, for either rule — no stored value compares equal to the input", () => {
            const expectedProblem = (ruleName: string): string =>
                `${ruleName}() cannot check the encrypted column 'accounts.secret' — ` +
                "ciphertext is random per write, so no stored value compares equal to the input";

            expect(problemOf(captureChainRefusal(() => v.string().unique(accounts.secret as never)))).toBe(expectedProblem("unique"));
            expect(problemOf(captureChainRefusal(() => v.string().exists(accounts.secret as never)))).toBe(expectedProblem("exists"));
            expect(problemOf(captureChainRefusal(() => v.number().unique(accounts.secret as never)))).toBe(expectedProblem("unique"));
        });

        test.each([
            ["numeric", accounts.balance, "balance"],
            ["float8", accounts.ratio, "ratio"],
            ["jsonb", accounts.settings, "settings"],
            ["tsvector", accounts.search, "search"],
            ["account_plan", accounts.plan, "plan"],
            ["int4", accounts.rank, "rank"],
            ["int8", accounts.id, "id"],
            ["int8", accounts.ledgerNumber, "ledgerNumber"],
        ] as const)("a string field refuses the %s column '%s'", (sqlType, column, property) => {
            expect(problemOf(captureChainRefusal(() => v.string().unique(column as never)))).toBe(
                `unique() on a string field cannot check the ${sqlType} column 'accounts.${property}' — ${STRING_FIELD_ACCEPTS}`
            );
        });

        test.each([
            ["text", accounts.email, "email"],
            ["uuid", accounts.externalId, "externalId"],
            ["numeric", accounts.balance, "balance"],
            ["float8", accounts.ratio, "ratio"],
            ["account_plan", accounts.plan, "plan"],
            ["int8", accounts.legacyNumber, "legacyNumber"],
            ["int8", accounts.ledgerNumber, "ledgerNumber"],
            ["bigserial", accounts.sequenceNumber, "sequenceNumber"],
        ] as const)("a number field refuses the %s column '%s'", (sqlType, column, property) => {
            expect(problemOf(captureChainRefusal(() => v.number().exists(column as never)))).toBe(
                `exists() on a number field cannot check the ${sqlType} column 'accounts.${property}' — ${NUMBER_FIELD_ACCEPTS}`
            );
        });
    });

    describe("the ignore option", () => {
        test("null is refused — it ignores nothing, and leaving the option out says so", () => {
            expect(problemOf(captureChainRefusal(() => v.string().unique(accounts.email, { ignore: null as never })))).toBe(
                "unique()'s ignore option takes the primary-key value of the row being updated — null ignores nothing; leave the option out instead"
            );
        });

        test("a table with no primary key cannot name the row to ignore", () => {
            expect(problemOf(captureChainRefusal(() => v.string().unique(auditEntries.message, { ignore: 1 })))).toBe(
                "unique()'s ignore option needs a table with a single-column primary key — 'audit_entries' has none; " +
                "scope the check with the where option instead"
            );
        });

        test("a table with a composite primary key cannot name the row with one value", () => {
            expect(problemOf(captureChainRefusal(() => v.string().unique(memberships.role, { ignore: 1 })))).toBe(
                "unique()'s ignore option needs a table with a single-column primary key — 'memberships' has a composite one; " +
                "scope the check with the where option instead"
            );
        });

        test.each([
            ["a fraction on an int8 key read as numbers", () => v.string().unique(accounts.email, { ignore: 13.37 }), "13.37", "accounts.id", "int8"],
            ["an unsafe integer on an int8 key read as numbers", () => v.string().unique(accounts.email, { ignore: 2 ** 53 }), String(2 ** 53), "accounts.id", "int8"],
            ["a string on an int8 key read as numbers", () => v.string().unique(accounts.email, { ignore: "4242" }), "4242", "accounts.id", "int8"],
            ["a bigint on an int8 key read as numbers", () => v.string().unique(accounts.email, { ignore: 4242n }), "4242", "accounts.id", "int8"],
            ["one past the int4 range on a serial key", () => v.string().unique(badges.code, { ignore: 2_147_483_648 }), "2147483648", "badges.id", "serial"],
            ["a malformed uuid on a uuid key", () => v.string().unique(devices.label, { ignore: "sentinel-key" }), "sentinel-key", "devices.id", "uuid"],
            ["a number on a uuid key", () => v.string().unique(devices.label, { ignore: 4242 }), "4242", "devices.id", "uuid"],
            ["a number on an int8 key read as bigints", () => v.string().unique(ledgerEntries.reference, { ignore: 4242 }), "4242", "ledger_entries.id", "int8"],
            ["one past the int8 range on an int8 key read as bigints", () => v.string().unique(ledgerEntries.reference, { ignore: 2n ** 63n }), String(2n ** 63n), "ledger_entries.id", "int8"],
        ] as const)("%s is refused, and the refusal never echoes the value", (_label, buildChain, echoedValue, keyPath, sqlType) => {
            const problem = problemOf(captureChainRefusal(buildChain));

            expect(problem).toBe(
                `unique()'s ignore option is not a value the primary key '${keyPath}' (${sqlType}) can hold — pass the key of the row being updated`
            );
            expect(problem).not.toContain(echoedValue);
        });
    });

    describe("the where option", () => {
        test.each([
            ["a string of SQL", () => "deleted_at is null"],
            ["a plain object", () => ({ kind: "isNull" })],
            ["a boolean", () => true],
            ["null", () => null],
        ])("%s is refused — where takes a boolean expression over the checked table", (_label, makeWhere) => {
            expect(problemOf(captureChainRefusal(() => v.string().unique(accounts.email, { where: makeWhere() as never })))).toBe(
                "unique()'s where option takes a boolean expression over 'accounts', such as accounts.deletedAt.isNull()"
            );
            expect(problemOf(captureChainRefusal(() => v.number().exists(teams.id, { where: makeWhere() as never })))).toBe(
                "exists()'s where option takes a boolean expression over 'teams', such as teams.deletedAt.isNull()"
            );
        });

        test("an expression over another table is refused, naming the alias it references", () => {
            expect(problemOf(captureChainRefusal(() => v.string().unique(accounts.email, { where: teams.archivedAt.isNull() as never })))).toBe(
                "unique()'s where option may only reference 'accounts', the checked column's table — it references 'teams'"
            );
        });

        test("an expression mixing the checked table with another is refused by the other", () => {
            const mixedCondition = accounts.deletedAt.isNull().and(teams.archivedAt.isNull());

            expect(problemOf(captureChainRefusal(() => v.string().unique(accounts.email, { where: mixedCondition as never })))).toBe(
                "unique()'s where option may only reference 'accounts', the checked column's table — it references 'teams'"
            );
        });

        test("the same table under another alias is another table to the check, which selects from one alias only", () => {
            const archivedAccounts = alias(accounts, "archived_accounts");

            expect(problemOf(captureChainRefusal(() => v.string().unique(accounts.email, { where: archivedAccounts.deletedAt.isNull() as never })))).toBe(
                "unique()'s where option may only reference 'accounts', the checked column's table — it references 'archived_accounts'"
            );
        });

        test("a sql fragment interpolating another table's column is refused by that column's alias", () => {
            expect(problemOf(captureChainRefusal(() => v.number().exists(teams.id, { where: sql<boolean>`${accounts.deletedAt} is null` as never })))).toBe(
                "exists()'s where option may only reference 'teams', the checked column's table — it references 'accounts'"
            );
        });
    });

    describe("when the refusal fires", () => {
        test("at the chain call itself — no validation run, and no database, is needed to see it", () => {
            // No database is bound here: a refusal that waited for a
            // value would surface as a missing database instead.
            expect(() => v.string().unique(accounts.balance as never)).toThrow(QueryBuildError);
            expect(() => v.string().unique(accounts.email, { ignore: null as never })).toThrow(QueryBuildError);
        });

        test("a refused call adds nothing to the field — no value check is left behind to fail later values", async () => {
            database = FakeRuleDatabase.bind();
            // Built to let a NUL through, which the field refuses by default
            // before any rule, so only a value check pushed here could fail it.
            const field = v.string({ allowNulCharacter: true });

            captureChainRefusal(() => field.unique(accounts.balance as never));

            // A NUL would fail the text value check had one been pushed.
            const result = await v.schema({ note: field }).validateWithoutThrow({ note: "a\u0000b" });

            expect(result.success).toBe(true);
            expect(database.statements()).toEqual([]);
        });

        test("a refusal inside a when() branch fires when the branch is built — during the run that applies it", async () => {
            database = FakeRuleDatabase.bind();

            const schema = v.schema({
                kind: v.string(),
                email: v.string().when("kind", {
                    is: "update",
                    then: function(field) { return field.unique(accounts.email, { ignore: null as never }); },
                }),
            });

            // The branch not taken builds nothing, so nothing refuses.
            expect((await schema.validateWithoutThrow({ kind: "create", email: "a@example.com" })).success).toBe(true);

            let refusal: unknown = null;

            try
            {
                await schema.validateWithoutThrow({ kind: "update", email: "a@example.com" });
            }
            catch (thrown)
            {
                refusal = thrown;
            }

            expect(refusal).toBeInstanceOf(QueryBuildError);
            expect(problemOf(refusal as QueryBuildError)).toContain("unique()'s ignore option takes the primary-key value");
        });
    });
});
