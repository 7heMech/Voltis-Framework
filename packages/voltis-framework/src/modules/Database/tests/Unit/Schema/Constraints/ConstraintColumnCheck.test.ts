import { describe, expect, test } from "bun:test";

import { ConstraintColumnCheck } from "@voltis/modules/Database/Schema/Constraints/ConstraintColumnCheck";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import { alias } from "@voltis/modules/Database/Schema/Helpers/alias";
import { users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";

/**
 * `ConstraintColumnCheck` is the one throw site behind every
 * plain-column position of the constraint helpers — `unique(...)`,
 * `include(...)` and `foreignKey(...)` each hand it their own verb
 * and their own encrypted-column refusal. Each shared refusal is
 * pinned here once, at the site that emits it, so the helper suites
 * need only prove their wiring. Every refusal fires before any table
 * is known, so `tableName` and `columnName` are `null` throughout.
 */

/**
 * One row per caller verb, so `test.each` spreads the verb as the
 * case's single argument.
 */
const VERBS = [["unique()"], ["include()"], ["foreignKey()"]] as const;
const REFUSAL = "ciphertext is random per write, so a unique constraint over it constrains nothing";

function captureSchemaDefinitionError(work: () => unknown): SchemaDefinitionError
{
    try
    {
        work();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(SchemaDefinitionError);

        return thrown as SchemaDefinitionError;
    }

    throw new Error("expected the check to throw SchemaDefinitionError, but it returned");
}

describe("ConstraintColumnCheck", () => {
    describe("requirePlainColumns() hands back the column nodes of a well-formed list", () => {
        test("returns one node per column, in list order, and each is the column's own node", () => {
            const nodes = ConstraintColumnCheck.requirePlainColumns([users.teamId, users.email], "unique()", REFUSAL);

            expect(nodes).toEqual([
                { kind: "column", table: "users", column: "team_id", property: "teamId" },
                { kind: "column", table: "users", column: "email", property: "email" },
            ]);
            expect(users.teamId.node).toBe(nodes[0]);
            expect(users.email.node).toBe(nodes[1]);
        });

        test("a single column is the one-element case", () => {
            const nodes = ConstraintColumnCheck.requirePlainColumns([users.email], "foreignKey()", REFUSAL);

            expect(nodes).toHaveLength(1);
            expect(users.email.node).toBe(nodes[0]);
        });

        test("two properties whose SQL names merely share a prefix are two distinct columns", () => {
            const nodes = ConstraintColumnCheck.requirePlainColumns([users.bigCount, users.bigCountNumber], "unique()", REFUSAL);

            expect(nodes.map((node) => node.column)).toEqual(["big_count", "big_count_number"]);
        });

        test("the same column through an alias is not 'twice' — the key is table alias AND property, and ownership is the resolver's to refuse", () => {
            const nodes = ConstraintColumnCheck.requirePlainColumns([users.email, alias(users, "u").email], "unique()", REFUSAL);

            expect(nodes.map((node) => node.table)).toEqual(["users", "u"]);
        });
    });

    describe("an empty list is refused with the caller's verb", () => {
        test.each(VERBS)("%s with no columns → 'needs at least one column', under that verb", (verb) => {
            const error = captureSchemaDefinitionError(() => ConstraintColumnCheck.requirePlainColumns([], verb, REFUSAL));

            expect(error.message).toContain(`${verb} needs at least one column`);
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });
    });

    describe("a computed expression is not a plain column", () => {
        test("a function over a column is refused as an expression", () => {
            const error = captureSchemaDefinitionError(() => ConstraintColumnCheck.requirePlainColumns([users.email.lower()], "unique()", REFUSAL));

            expect(error.message).toContain("unique() takes plain columns — received an expression");
        });

        test("arithmetic over a column is refused as an expression, through the single-column check", () => {
            const error = captureSchemaDefinitionError(() => ConstraintColumnCheck.requirePlainColumn(users.loginCount.plus(1), "unique()", REFUSAL));

            expect(error.message).toContain("unique() takes plain columns — received an expression");
        });

        test("an ordered column (`.desc()`) is not an expression at all — it is described as an object", () => {
            const error = captureSchemaDefinitionError(() => ConstraintColumnCheck.requirePlainColumns([users.email.desc()], "foreignKey()", REFUSAL));

            expect(error.message).toContain("foreignKey() takes plain columns — received an object");
        });
    });

    describe("a value that is not an expression is described by what it is", () => {
        test.each([
            ["email", "a string"],
            [42, "a number"],
            [Number.NaN, "a number"],
            [true, "a boolean"],
            [10n, "a bigint"],
            [null, "null"],
            [undefined, "undefined"],
            [{}, "an object"],
            [[], "an object"],
            [Symbol("column"), "a symbol"],
            [(): number => 1, "a function"],
        ])("%p → 'unique() takes plain columns — received %s'", (value, description) => {
            const error = captureSchemaDefinitionError(() => ConstraintColumnCheck.requirePlainColumns([value], "unique()", REFUSAL));

            expect(error.message).toContain(`unique() takes plain columns — received ${description}`);
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("a column-shaped plain object is still an object — only an Expression instance carries a column node", () => {
            const lookalike = { node: { kind: "column", table: "users", column: "email", property: "email" }, family: "text" };
            const error = captureSchemaDefinitionError(() => ConstraintColumnCheck.requirePlainColumn(lookalike, "include()", REFUSAL));

            expect(error.message).toContain("include() takes plain columns — received an object");
        });

        test("a bad item is refused at its own position, after the good items before it have passed", () => {
            const error = captureSchemaDefinitionError(() => ConstraintColumnCheck.requirePlainColumns([users.email, users.teamId, null], "foreignKey()", REFUSAL));

            expect(error.message).toContain("foreignKey() takes plain columns — received null");
        });
    });

    describe("an encrypted column is refused with the caller's refusal text", () => {
        test("the property name and the caller's refusal are both echoed", () => {
            const error = captureSchemaDefinitionError(() => ConstraintColumnCheck.requirePlainColumns([users.journal], "unique()", REFUSAL));

            expect(error.message).toContain(`unique() cannot include the encrypted column 'journal' — ${REFUSAL}`);
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("the refusal text is the caller's, verbatim — a different caller reads its own reason back", () => {
            const includeRefusal = "ciphertext is random per write, so an index over it serves no lookup";
            const error = captureSchemaDefinitionError(() => ConstraintColumnCheck.requirePlainColumn(users.journal, "include()", includeRefusal));

            expect(error.message).toContain(`include() cannot include the encrypted column 'journal' — ${includeRefusal}`);
        });

        test("an encrypted jsonb column is refused the same way — the family decides, not the SQL type", () => {
            const error = captureSchemaDefinitionError(() => ConstraintColumnCheck.requirePlainColumns([users.profile], "foreignKey()", REFUSAL));

            expect(error.message).toContain("foreignKey() cannot include the encrypted column 'profile'");
        });

        test("a plain column beside it does not smuggle an encrypted column through", () => {
            const error = captureSchemaDefinitionError(() => ConstraintColumnCheck.requirePlainColumns([users.email, users.journal], "unique()", REFUSAL));

            expect(error.message).toContain("unique() cannot include the encrypted column 'journal'");
        });
    });

    describe("a column listed twice is refused, after every item has passed the shape checks", () => {
        test.each(VERBS)("%s naming 'email' twice → 'names the column 'email' twice — list each column once'", (verb) => {
            const error = captureSchemaDefinitionError(() => ConstraintColumnCheck.requirePlainColumns([users.email, users.email], verb, REFUSAL));

            expect(error.message).toContain(`${verb} names the column 'email' twice — list each column once`);
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("the duplicate is named by property, with other columns between the two listings", () => {
            const error = captureSchemaDefinitionError(() => ConstraintColumnCheck.requirePlainColumns([users.teamId, users.email, users.teamId], "unique()", REFUSAL));

            expect(error.message).toContain("unique() names the column 'teamId' twice");
        });

        test("a non-column between two listings of one column is reported first — the shape checks run over every item before the distinct check", () => {
            const error = captureSchemaDefinitionError(() => ConstraintColumnCheck.requirePlainColumns([users.email, "x", users.email], "unique()", REFUSAL));

            expect(error.message).toContain("unique() takes plain columns — received a string");
            expect(error.message).not.toContain("twice");
        });

        test("an encrypted column listed twice reports the encryption, not the repeat — the per-item checks come first", () => {
            const error = captureSchemaDefinitionError(() => ConstraintColumnCheck.requirePlainColumns([users.journal, users.journal], "unique()", REFUSAL));

            expect(error.message).toContain("unique() cannot include the encrypted column 'journal'");
            expect(error.message).not.toContain("twice");
        });
    });

    describe("requirePlainColumn() is the single-item form of the same checks", () => {
        test("a plain column returns its own node", () => {
            expect(users.teamId.node).toBe(ConstraintColumnCheck.requirePlainColumn(users.teamId, "unique()", REFUSAL));
        });

        test("a non-expression is described by what it is, under the caller's verb", () => {
            const error = captureSchemaDefinitionError(() => ConstraintColumnCheck.requirePlainColumn(undefined, "foreignKey()", REFUSAL));

            expect(error.message).toContain("foreignKey() takes plain columns — received undefined");
        });
    });
});
