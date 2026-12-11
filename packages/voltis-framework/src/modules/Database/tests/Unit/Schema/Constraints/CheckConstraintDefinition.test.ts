import { describe, expect, test } from "bun:test";

import { CheckConstraintDefinition } from "#voltis/modules/Database/Schema/Constraints/CheckConstraintDefinition";
import { SchemaDefinitionError } from "#voltis/modules/Database/Errors/SchemaDefinitionError";
import { check } from "#voltis/modules/Database/Schema/Helpers/check";
import { users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { BooleanExpression } from "#voltis/modules/Database/Query/Expressions/Expression";

/**
 * `check(name, condition)` records exactly two facts. The name is
 * always explicit — a check has no column list to derive one from —
 * so it is judged first, and the condition is judged as an expression
 * object, since the resolver reads its node later. The 63-byte name
 * limit is the resolver's, so a long name constructs here.
 */

function captureSchemaDefinitionError(declaration: () => unknown): SchemaDefinitionError
{
    try
    {
        declaration();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(SchemaDefinitionError);

        return thrown as SchemaDefinitionError;
    }

    throw new Error("expected the declaration to throw SchemaDefinitionError, but it returned");
}

/**
 * The adversarial inputs are the shapes the types refuse, forced past
 * them once, here, rather than with a cast at every call site.
 */
function forcedName(value: unknown): string
{
    return value as string;
}

function forcedCondition(value: unknown): BooleanExpression<string, boolean, boolean | null>
{
    return value as BooleanExpression<string, boolean, boolean | null>;
}

const LOGIN_COUNT_NODE = { kind: "column", table: "users", column: "login_count", property: "loginCount" } as const;

describe("CheckConstraintDefinition", () => {
    describe("check() records the declaration's facts", () => {
        test("records the name and the condition as the expression object itself — the resolver reads its node", () => {
            const condition = users.loginCount.gt(0);
            const declaration = check("users_login_count_positive", condition);

            expect(declaration).toBeInstanceOf(CheckConstraintDefinition);
            expect(declaration.name).toBe("users_login_count_positive");
            expect(declaration.condition).toBe(condition);
            expect(declaration.condition.node).toEqual({
                kind: "binary",
                operator: ">",
                left: LOGIN_COUNT_NODE,
                right: expect.objectContaining({ kind: "bind", value: 0 }),
            });
        });

        test("a composite condition is recorded whole — one check, one boolean expression", () => {
            const condition = users.loginCount.gt(0).and(users.active.isTrue());
            const declaration = check("users_active_login", condition);

            expect(declaration.condition).toBe(condition);
            expect(declaration.condition.node.kind).toBe("logical");
        });

        test("a name over Postgres's 63-byte identifier limit constructs here — the limit is the resolver's", () => {
            const sixtyFourBytes = "a".repeat(64);

            expect(check(sixtyFourBytes, users.loginCount.gt(0)).name).toBe(sixtyFourBytes);
        });

        test("only emptiness and NUL are refused in a name: DEL, a surrogate pair, a lone surrogate and a combining sequence are recorded verbatim", () => {
            const nameWithDel = "a\x7Fb";

            expect(nameWithDel.charCodeAt(1)).toBe(0x7f);

            for (const name of [nameWithDel, "check_\u{1F642}", "check_\uD800", "cafe\u0301_check"])
            {
                expect(check(name, users.loginCount.gt(0)).name).toBe(name);
            }
        });
    });

    describe("check() refuses a declaration it cannot record", () => {
        test("an empty name is refused", () => {
            const error = captureSchemaDefinitionError(() => check("", users.loginCount.gt(0)));

            expect(error.message).toContain("check() needs a non-empty constraint name without NUL characters");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("a name containing NUL is refused", () => {
            const nameWithNul = "a\x00b";

            expect(nameWithNul.charCodeAt(1)).toBe(0);

            const error = captureSchemaDefinitionError(() => check(nameWithNul, users.loginCount.gt(0)));

            expect(error.message).toContain("check() needs a non-empty constraint name without NUL characters");
        });

        test("a name that is not a string is refused through the same guard", () => {
            const error = captureSchemaDefinitionError(() => check(forcedName(42), users.loginCount.gt(0)));

            expect(error.message).toContain("check() needs a non-empty constraint name without NUL characters");
        });

        test("a condition that is not an expression is refused", () => {
            const error = captureSchemaDefinitionError(() => check("users_login_count_positive", forcedCondition(true)));

            expect(error.message).toContain("check() takes a boolean expression");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test.each([
            ["a string", "login_count > 0"],
            ["null", null],
            ["undefined", undefined],
            ["an expression-shaped plain object", { node: { kind: "binary" }, referencedAliases: ["users"] }],
        ])("the condition guard is by class, not by shape — %s is refused", (_label, condition) => {
            const error = captureSchemaDefinitionError(() => check("users_login_count_positive", forcedCondition(condition)));

            expect(error.message).toContain("check() takes a boolean expression");
        });

        test("the name is judged before the condition: an empty name beside a non-expression reports the name", () => {
            const error = captureSchemaDefinitionError(() => check("", forcedCondition(true)));

            expect(error.message).toContain("check() needs a non-empty constraint name without NUL characters");
            expect(error.message).not.toContain("check() takes a boolean expression");
        });
    });
});
