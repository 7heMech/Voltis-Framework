import { describe, expect, test } from "bun:test";

import { Expression, OrderExpression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { SchemaDefinitionError } from "#voltis/modules/Database/Errors/SchemaDefinitionError";
import { TableConstraintResolver } from "#voltis/modules/Database/Schema/Constraints/TableConstraintResolver";
import { alias } from "#voltis/modules/Database/Schema/Helpers/alias";
import { check } from "#voltis/modules/Database/Schema/Helpers/check";
import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { foreignKey } from "#voltis/modules/Database/Schema/Helpers/foreignKey";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { index } from "#voltis/modules/Database/Schema/Helpers/index";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import { unique } from "#voltis/modules/Database/Schema/Helpers/unique";
import { teams, users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { TableConstraintCallbacks } from "#voltis/modules/Database/Schema/Types/TableConstraintCallbacks";
import type { TableConstraints } from "#voltis/modules/Database/Schema/Types/TableConstraints";

/**
 * `TableConstraintResolver` runs the four table-level callbacks of
 * `table()` against the provisional reference and turns what they
 * hand back into plain data. The shapes are pinned through the
 * resolver directly; the end-to-end names — and the one refusal that
 * is the table's rather than the resolver's — go through `table()`.
 * The table under test is declared here because the declaration IS
 * the subject; `users` and `teams` serve only as foreign-key targets
 * and as columns another table owns.
 */

const t = table("t", {
    id: serial().primaryKey(),
    email: text(),
    name: text().nullable(),
    plan: text(),
    teamId: integer(),
    userId: integer(),
    loginCount: integer(),
    createdAt: timestamptz(),
});

const other = table("other", {
    col: integer(),
});

type LocalTable = typeof t;

const resolver = new TableConstraintResolver(t);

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

    throw new Error("expected the resolution to throw SchemaDefinitionError, but it returned");
}

/**
 * Whatever a resolution throws, of any class — for pinning that an
 * error raised inside a callback reaches the caller as the very object
 * that was thrown.
 */
function captureThrown(work: () => unknown): unknown
{
    try
    {
        work();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected the resolution to throw, but it returned");
}

/**
 * The callbacks type admits only the right declaration class in an
 * array; the resolver's runtime guards exist for what a plain
 * JavaScript caller can hand back instead. The adversarial cases
 * build the callbacks untyped and cast once, here.
 */
function resolveUntyped(callbacks: Record<string, (reference: LocalTable) => unknown>): TableConstraints
{
    return resolver.resolve(callbacks as unknown as TableConstraintCallbacks<LocalTable>);
}

/**
 * One callback slot holding something other than a function — the
 * resolver's function guard exists for what a plain JavaScript caller
 * can put there in place of a callback. Cast once, here, like
 * `resolveUntyped`.
 */
function resolveWithCallbackValue(callbackName: keyof TableConstraintCallbacks<LocalTable>, value: unknown): TableConstraints
{
    return resolver.resolve({ [callbackName]: value } as unknown as TableConstraintCallbacks<LocalTable>);
}

/**
 * Non-function values the callbacks type rejects, each beside the
 * `typeof` word the guard's message carries for it — `null` is the
 * one value described by its own name rather than `typeof`, so it is
 * pinned on its own.
 */
const NON_FUNCTION_CALLBACK_VALUES: readonly (readonly [label: string, value: unknown, describedAs: string])[] = [
    ["a number", 42, "number"],
    ["NaN", Number.NaN, "number"],
    ["a boolean", true, "boolean"],
    ["a plain object", {}, "object"],
    ["a symbol", Symbol("uniques"), "symbol"],
    ["a bigint", 1n, "bigint"],
];

/**
 * Every function value in the resolved data, by path — the sole one
 * allowed is a foreign key's `target`.
 */
function collectFunctionPaths(value: unknown, path: string, found: string[]): string[]
{
    if (typeof value === "function")
    {
        found.push(path);
    }
    else if (Array.isArray(value))
    {
        value.forEach((item, position) => collectFunctionPaths(item, `${path}[${position}]`, found));
    }
    else if (typeof value === "object" && value !== null)
    {
        for (const [key, nested] of Object.entries(value))
        {
            collectFunctionPaths(nested, `${path}.${key}`, found);
        }
    }

    return found;
}

/**
 * Whether any value at any depth is still an expression object
 * rather than its node.
 */
function containsExpressionInstance(value: unknown): boolean
{
    if (value instanceof Expression || value instanceof OrderExpression)
    {
        return true;
    }

    if (Array.isArray(value))
    {
        return value.some((item) => containsExpressionInstance(item));
    }

    if (typeof value === "object" && value !== null)
    {
        return Object.values(value).some((nested) => containsExpressionInstance(nested));
    }

    return false;
}

describe("TableConstraintResolver", () => {
    describe("the callbacks and what they receive", () => {
        test("resolve({}) hands back four empty lists", () => {
            expect(resolver.resolve({})).toEqual({ indexes: [], uniqueConstraints: [], checkConstraints: [], foreignKeys: [] });
        });

        test("each callback receives the reference itself, not a copy", () => {
            const received: unknown[] = [];

            resolver.resolve({
                indexes: (reference) => { received.push(reference); return []; },
                uniques: (reference) => { received.push(reference); return []; },
                checks: (reference) => { received.push(reference); return []; },
                foreignKeys: (reference) => { received.push(reference); return []; },
            });

            expect(received).toHaveLength(4);
            expect(received.every((reference) => reference === t)).toBe(true);
        });

        test("a callback returning an empty array contributes nothing and leaves the other lists empty", () => {
            expect(resolver.resolve({ indexes: () => [], checks: () => [] })).toEqual({
                indexes: [],
                uniqueConstraints: [],
                checkConstraints: [],
                foreignKeys: [],
            });
        });
    });

    describe("an index resolves to plain nodes and a name", () => {
        test("index(t.email) → the generated name, one item, and the defaults", () => {
            const { indexes } = resolver.resolve({ indexes: (reference) => [index(reference.email)] });

            expect(indexes).toEqual([{
                name: "t_email_idx",
                items: [{ expression: { kind: "column", table: "t", column: "email", property: "email" }, direction: null, nulls: null }],
                isUnique: false,
                method: "btree",
                condition: null,
                includedColumns: [],
            }]);
        });

        test("the full chain — unique, using, where, include, name — resolves every fact", () => {
            const condition = t.plan.eq("pro");
            const { indexes } = resolver.resolve({
                indexes: (reference) => [index(reference.email).unique().using("gin").where(condition).include(reference.name).name("t_pro_idx")],
            });

            expect(indexes).toHaveLength(1);
            expect(indexes[0]?.name).toBe("t_pro_idx");
            expect(indexes[0]?.isUnique).toBe(true);
            expect(indexes[0]?.method).toBe("gin");
            expect(indexes[0]?.includedColumns).toEqual([{ propertyName: "name", columnName: "name" }]);
        });

        test("the condition is the expression's NODE, never the expression object", () => {
            const condition = t.plan.eq("pro");
            const { indexes } = resolver.resolve({ indexes: (reference) => [index(reference.email).where(condition)] });

            expect(indexes[0]?.condition).toBe(condition.node);
            expect(indexes[0]?.condition).not.toBeInstanceOf(Expression);
            expect(indexes[0]?.condition).toEqual({
                kind: "binary",
                operator: "=",
                left: { kind: "column", table: "t", column: "plan", property: "plan" },
                right: { kind: "bind", value: "pro", castTo: null },
            });
        });

        test("an ordered item keeps its direction and null placement", () => {
            const { indexes } = resolver.resolve({ indexes: (reference) => [index(reference.createdAt.desc().nullsFirst())] });

            expect(indexes[0]?.items).toEqual([{
                expression: { kind: "column", table: "t", column: "created_at", property: "createdAt" },
                direction: "desc",
                nulls: "nulls first",
            }]);
        });

        test("two indexes resolve in declaration order", () => {
            const { indexes } = resolver.resolve({ indexes: (reference) => [index(reference.email), index(reference.teamId)] });

            expect(indexes.map((resolved) => resolved.name)).toEqual(["t_email_idx", "t_team_id_idx"]);
        });
    });

    describe("generated index names use SQL column names and Postgres's labels", () => {
        test("index(t.teamId) → 't_team_id_idx', the SQL name, not the property", () => {
            expect(resolver.resolve({ indexes: (reference) => [index(reference.teamId)] }).indexes[0]?.name).toBe("t_team_id_idx");
        });

        test("index(t.teamId, t.createdAt.desc()) → 't_team_id_created_at_idx' — direction does not label", () => {
            expect(resolver.resolve({ indexes: (reference) => [index(reference.teamId, reference.createdAt.desc())] }).indexes[0]?.name)
                .toBe("t_team_id_created_at_idx");
        });

        test("index(t.email.lower()) → 't_lower_idx', the function's name", () => {
            expect(resolver.resolve({ indexes: (reference) => [index(reference.email.lower())] }).indexes[0]?.name).toBe("t_lower_idx");
        });

        test("index(t.loginCount.plus(1)) → 't_expr_idx'", () => {
            expect(resolver.resolve({ indexes: (reference) => [index(reference.loginCount.plus(1))] }).indexes[0]?.name).toBe("t_expr_idx");
        });

        test("two expression indexes both derive 't_expr_idx' — the resolver accepts the pair; the collision is the table's to refuse", () => {
            const { indexes } = resolver.resolve({
                indexes: (reference) => [index(reference.loginCount.plus(1)), index(reference.loginCount.minus(1))],
            });

            expect(indexes.map((resolved) => resolved.name)).toEqual(["t_expr_idx", "t_expr_idx"]);
        });

        test("through table(), the same pair is refused by the distinct-name check", () => {
            const error = captureSchemaDefinitionError(() => table("t", { loginCount: integer() }, {
                indexes: (reference) => [index(reference.loginCount.plus(1)), index(reference.loginCount.minus(1))],
            }));

            expect(error.message).toContain("two indexes or constraints on 't' resolve to the name 't_expr_idx'");
            // Both declarations are table-level, so the remedy is the neutral one — no column's own modifier is in play.
            expect(error.message).toEndWith("— drop one of the two, or give one a different name");
            expect(error.tableName).toBe("t");
        });
    });

    describe("a unique constraint resolves to its columns, its null rule and a name", () => {
        test("unique(t.teamId, t.email).nullsNotDistinct() → the generated name, both columns, nullsAreNotDistinct true", () => {
            const { uniqueConstraints } = resolver.resolve({ uniques: (reference) => [unique(reference.teamId, reference.email).nullsNotDistinct()] });

            expect(uniqueConstraints).toEqual([{
                name: "t_team_id_email_key",
                columns: [{ propertyName: "teamId", columnName: "team_id" }, { propertyName: "email", columnName: "email" }],
                nullsAreNotDistinct: true,
            }]);
        });

        test("an explicit .name('x') is recorded as 'x', and nullsAreNotDistinct defaults to false", () => {
            const { uniqueConstraints } = resolver.resolve({ uniques: (reference) => [unique(reference.teamId, reference.email).name("x")] });

            expect(uniqueConstraints[0]?.name).toBe("x");
            expect(uniqueConstraints[0]?.nullsAreNotDistinct).toBe(false);
        });
    });

    describe("a check constraint resolves to its explicit name and the condition's node", () => {
        test("check('t_login_positive', t.loginCount.gt(0)) → { name, condition: <node> }", () => {
            const condition = t.loginCount.gt(0);
            const { checkConstraints } = resolver.resolve({ checks: () => [check("t_login_positive", condition)] });

            expect(checkConstraints).toEqual([{
                name: "t_login_positive",
                condition: {
                    kind: "binary",
                    operator: ">",
                    left: { kind: "column", table: "t", column: "login_count", property: "loginCount" },
                    right: { kind: "bind", value: 0, castTo: null },
                },
            }]);
            expect(checkConstraints[0]?.condition).toBe(condition.node);
        });
    });

    describe("a foreign key resolves to its columns, the same thunk, and the actions", () => {
        test("foreignKey(t.userId, t.teamId).references(…, { onDelete, deferrable }) → the generated name and every action fact", () => {
            const target = (): readonly { readonly $table: string; readonly $column: string }[] => [users.id, teams.id];
            const { foreignKeys } = resolver.resolve({
                foreignKeys: (reference) => [foreignKey(reference.userId, reference.teamId).references(target, { onDelete: "cascade", deferrable: "initially deferred" })],
            });

            expect(foreignKeys).toHaveLength(1);
            expect(foreignKeys[0]?.name).toBe("t_user_id_team_id_fkey");
            expect(foreignKeys[0]?.columns).toEqual([{ propertyName: "userId", columnName: "user_id" }, { propertyName: "teamId", columnName: "team_id" }]);
            expect(foreignKeys[0]?.target).toBe(target);
            expect(foreignKeys[0]?.onDelete).toBe("cascade");
            expect(foreignKeys[0]?.onUpdate).toBeNull();
            expect(foreignKeys[0]?.deferrable).toBe("initially deferred");
        });

        test("the thunk is stored uncalled — resolution never evaluates the target", () => {
            let calls = 0;
            const target = (): readonly { readonly $table: string; readonly $column: string }[] => { calls += 1; return [users.id]; };

            resolver.resolve({ foreignKeys: (reference) => [foreignKey(reference.userId).references(target)] });

            expect(calls).toBe(0);
        });

        test("an explicit .name('fk_x') is recorded as 'fk_x'", () => {
            const { foreignKeys } = resolver.resolve({
                foreignKeys: (reference) => [foreignKey(reference.userId).references(() => [users.id]).name("fk_x")],
            });

            expect(foreignKeys[0]?.name).toBe("fk_x");
        });

        test("the referenced table is another table's — the ownership rule covers the referencing columns only", () => {
            const { foreignKeys } = resolver.resolve({ foreignKeys: (reference) => [foreignKey(reference.userId).references(() => [other.col])] });

            expect(foreignKeys[0]?.name).toBe("t_user_id_fkey");
        });
    });

    describe("the resolved data is plain — nodes and names, nothing bound to a column object", () => {
        test("no expression object survives, and the only function is a foreign key's target", () => {
            const resolved = resolver.resolve({
                indexes: (reference) => [index(reference.email.lower(), reference.createdAt.desc()).where(reference.plan.eq("pro")).include(reference.name)],
                uniques: (reference) => [unique(reference.teamId, reference.email)],
                checks: (reference) => [check("t_login_positive", reference.loginCount.gt(0))],
                foreignKeys: (reference) => [foreignKey(reference.userId).references(() => [users.id])],
            });

            expect(containsExpressionInstance(resolved)).toBe(false);
            expect(collectFunctionPaths(resolved, "resolved", [])).toEqual(["resolved.foreignKeys[0].target"]);
        });
    });

    describe("an explicit name is bounded at 63 bytes, per kind", () => {
        test("a 64-byte .name() on an index → 'the index name …'", () => {
            const error = captureSchemaDefinitionError(() => resolver.resolve({ indexes: (reference) => [index(reference.email).name("a".repeat(64))] }));

            expect(error.message).toContain(`the index name '${"a".repeat(64)}' is 64 bytes`);
            expect(error.tableName).toBe("t");
            expect(error.columnName).toBeNull();
        });

        test("a 63-byte .name() on an index is accepted", () => {
            expect(resolver.resolve({ indexes: (reference) => [index(reference.email).name("a".repeat(63))] }).indexes[0]?.name).toBe("a".repeat(63));
        });

        test("a 64-byte .name() on a unique → 'the unique constraint name …'", () => {
            const error = captureSchemaDefinitionError(() => resolver.resolve({ uniques: (reference) => [unique(reference.email).name("a".repeat(64))] }));

            expect(error.message).toContain(`the unique constraint name '${"a".repeat(64)}' is 64 bytes`);
            expect(error.tableName).toBe("t");
            expect(error.columnName).toBeNull();
        });

        test("a 64-byte .name() on a foreign key → 'the foreign key name …'", () => {
            const error = captureSchemaDefinitionError(() => resolver.resolve({
                foreignKeys: (reference) => [foreignKey(reference.userId).references(() => [users.id]).name("a".repeat(64))],
            }));

            expect(error.message).toContain(`the foreign key name '${"a".repeat(64)}' is 64 bytes`);
            expect(error.tableName).toBe("t");
            expect(error.columnName).toBeNull();
        });

        test("check(64 × 'a', …) → 'the check constraint name …' — the check's name is always explicit", () => {
            const error = captureSchemaDefinitionError(() => resolver.resolve({ checks: (reference) => [check("a".repeat(64), reference.loginCount.gt(0))] }));

            expect(error.message).toContain(`the check constraint name '${"a".repeat(64)}' is 64 bytes`);
            expect(error.tableName).toBe("t");
            expect(error.columnName).toBeNull();
        });

        test("check(63 × 'a', …) is accepted", () => {
            expect(resolver.resolve({ checks: (reference) => [check("a".repeat(63), reference.loginCount.gt(0))] }).checkConstraints[0]?.name).toBe("a".repeat(63));
        });
    });

    describe("a generated name over a long table name is refused with the generated phrase", () => {
        const longTable = table("a".repeat(60), { email: text() });
        const longResolver = new TableConstraintResolver(longTable);

        test("a table-level unique → 'the generated unique constraint name … name it explicitly'", () => {
            const error = captureSchemaDefinitionError(() => longResolver.resolve({ uniques: (reference) => [unique(reference.email)] }));

            expect(error.message).toContain(`the generated unique constraint name '${"a".repeat(60)}_email_key' is 70 bytes`);
            expect(error.message).toContain("name it explicitly with .name('…')");
            expect(error.tableName).toBe("a".repeat(60));
            expect(error.columnName).toBeNull();
        });

        test("an index → 'the generated index name …'", () => {
            const error = captureSchemaDefinitionError(() => longResolver.resolve({ indexes: (reference) => [index(reference.email)] }));

            expect(error.message).toContain(`the generated index name '${"a".repeat(60)}_email_idx' is 70 bytes`);
            expect(error.message).toContain("name it explicitly with .name('…')");
            expect(error.tableName).toBe("a".repeat(60));
            expect(error.columnName).toBeNull();
        });

        test("a foreign key → 'the generated foreign key name …'", () => {
            const error = captureSchemaDefinitionError(() => longResolver.resolve({
                foreignKeys: (reference) => [foreignKey(reference.email).references(() => [users.email])],
            }));

            expect(error.message).toContain(`the generated foreign key name '${"a".repeat(60)}_email_fkey' is 71 bytes`);
            expect(error.message).toContain("name it explicitly with .name('…')");
            expect(error.tableName).toBe("a".repeat(60));
            expect(error.columnName).toBeNull();
        });

        test("an explicit .name() sidesteps the generated limit on the same table", () => {
            expect(longResolver.resolve({ uniques: (reference) => [unique(reference.email).name("short")] }).uniqueConstraints[0]?.name).toBe("short");
        });
    });

    /**
     * A column's own `.unique()`, `.index()` and `.references()` are
     * lifted to the table level by `table()` itself, not by the
     * resolver — a separate naming site that must reach the same
     * convention, so a long table name is refused there with the same
     * generated phrase and byte count. Its advice is its own: no column
     * modifier takes a name, so the refusal points at the table-level
     * callback where `.name()` is available.
     */
    describe("through table(), a column's own constraint over a long table name is refused with the generated phrase and advice to move it to the table's callback", () => {
        const LONG_TABLE_NAME = "a".repeat(60);
        const SHORTEN_ADVICE = "where .name('…') is available, or shorten the table or column name";

        test("text().unique() → 'the generated unique constraint name … is 70 bytes', attributed to the table and no column", () => {
            const error = captureSchemaDefinitionError(() => table(LONG_TABLE_NAME, { email: text().unique() }));

            expect(error.message).toContain(`the generated unique constraint name '${LONG_TABLE_NAME}_email_key' is 70 bytes`);
            expect(error.message).toContain(`a column's own unique() cannot take a name, so declare the unique constraint in the table's uniques callback instead, ${SHORTEN_ADVICE}`);
            expect(error.message).not.toContain("name it explicitly");
            expect(error.tableName).toBe(LONG_TABLE_NAME);
            expect(error.columnName).toBeNull();
        });

        test("text().index() → 'the generated index name … is 70 bytes', pointing at the indexes callback", () => {
            const error = captureSchemaDefinitionError(() => table(LONG_TABLE_NAME, { email: text().index() }));

            expect(error.message).toContain(`the generated index name '${LONG_TABLE_NAME}_email_idx' is 70 bytes`);
            expect(error.message).toContain(`a column's own index() cannot take a name, so declare the index in the table's indexes callback instead, ${SHORTEN_ADVICE}`);
            expect(error.message).not.toContain("name it explicitly");
            expect(error.tableName).toBe(LONG_TABLE_NAME);
            expect(error.columnName).toBeNull();
        });

        test("integer().references(…) → 'the generated foreign key name … is 73 bytes', over the SQL column name, pointing at the foreignKeys callback", () => {
            const error = captureSchemaDefinitionError(() => table(LONG_TABLE_NAME, { userId: integer().references(() => users.id) }));

            expect(error.message).toContain(`the generated foreign key name '${LONG_TABLE_NAME}_user_id_fkey' is 73 bytes`);
            expect(error.message).toContain(
                `a column's own references() or foreignId() cannot take a name, so declare the foreign key in the table's foreignKeys callback instead, ${SHORTEN_ADVICE}`
            );
            expect(error.message).not.toContain("name it explicitly");
            expect(error.tableName).toBe(LONG_TABLE_NAME);
            expect(error.columnName).toBeNull();
        });

        test("foreignId(…) reaches the same refusal as references(), since it declares one", () => {
            const owners = table("owners", { id: idPrimaryKey() });
            const error = captureSchemaDefinitionError(() => table(LONG_TABLE_NAME, { ownerId: foreignId(() => owners.id) }));

            expect(error.message).toContain(`the generated foreign key name '${LONG_TABLE_NAME}_owner_id_fkey' is 74 bytes`);
            expect(error.message).toContain("a column's own references() or foreignId() cannot take a name");
            expect(error.message).not.toContain("name it explicitly");
        });

        test("a lifted unique whose generated name is exactly 63 bytes lands on the definition under that name", () => {
            const boundaryTableName = "a".repeat(53);
            const declared = table(boundaryTableName, { email: text().unique() });

            expect(declared.$definition.uniqueConstraints.map((constraint) => constraint.name)).toEqual([`${boundaryTableName}_email_key`]);
        });
    });

    describe("a callback must be a function — omitted is the one absence allowed, null is not", () => {
        const CALLBACK_NAMES = [["indexes"], ["uniques"], ["checks"], ["foreignKeys"]] as const;

        test.each(CALLBACK_NAMES)("the %s callback given a string → 'must be a function — received string', naming that callback and 't'", (callbackName) => {
            const error = captureSchemaDefinitionError(() => resolveWithCallbackValue(callbackName, "index(t.email)"));

            expect(error.message).toContain(`the ${callbackName} callback of 't' must be a function — received string`);
            expect(error.message).not.toContain("must return an array");
            expect(error.tableName).toBe("t");
            expect(error.columnName).toBeNull();
        });

        test.each(CALLBACK_NAMES)("the %s callback given null → 'must be a function — received null' — described by name, never as 'object'", (callbackName) => {
            const error = captureSchemaDefinitionError(() => resolveWithCallbackValue(callbackName, null));

            expect(error.message).toContain(`the ${callbackName} callback of 't' must be a function — received null`);
            expect(error.message).not.toContain("received object");
            expect(error.tableName).toBe("t");
            expect(error.columnName).toBeNull();
        });

        test("an explicit undefined reads as omitted — the four lists stay empty and nothing is refused", () => {
            expect(resolveWithCallbackValue("indexes", undefined)).toEqual({ indexes: [], uniqueConstraints: [], checkConstraints: [], foreignKeys: [] });
        });

        test("the declarations handed over directly — an array where a callback returning one belongs — are 'received object'", () => {
            const error = captureSchemaDefinitionError(() => resolveWithCallbackValue("indexes", [index(t.email)]));

            expect(error.message).toContain("the indexes callback of 't' must be a function — received object");
            expect(error.tableName).toBe("t");
        });

        test.each(NON_FUNCTION_CALLBACK_VALUES)("uniques given %s is refused with the value's typeof word", (_label, value, describedAs) => {
            const error = captureSchemaDefinitionError(() => resolveWithCallbackValue("uniques", value));

            expect(error.message).toContain(`the uniques callback of 't' must be a function — received ${describedAs}`);
            expect(error.tableName).toBe("t");
            expect(error.columnName).toBeNull();
        });

        test("the guard runs per callback in resolution order — a string indexes callback is refused before uniques is ever invoked", () => {
            let uniquesInvocations = 0;
            const error = captureSchemaDefinitionError(() => resolver.resolve({
                indexes: "index(t.email)",
                uniques: () => { uniquesInvocations += 1; return []; },
            } as unknown as TableConstraintCallbacks<LocalTable>));

            expect(error.message).toContain("the indexes callback of 't' must be a function — received string");
            expect(uniquesInvocations).toBe(0);
        });

        test("a valid indexes callback beside a null foreignKeys runs before the refusal — the guard is per callback, not a whole-object precheck", () => {
            let indexesInvocations = 0;
            const error = captureSchemaDefinitionError(() => resolver.resolve({
                indexes: () => { indexesInvocations += 1; return []; },
                foreignKeys: null,
            } as unknown as TableConstraintCallbacks<LocalTable>));

            expect(error.message).toContain("the foreignKeys callback of 't' must be a function — received null");
            expect(indexesInvocations).toBe(1);
        });

        test("through table(), a null callback is not 'no callback' — the declaration reaches the resolver's guard rather than the callback-free path", () => {
            const error = captureSchemaDefinitionError(() => table("t", { email: text() }, { foreignKeys: null } as never));

            expect(error.message).toContain("the foreignKeys callback of 't' must be a function — received null");
            expect(error.tableName).toBe("t");
            expect(error.columnName).toBeNull();
        });
    });

    describe("a callback must return an array", () => {
        const CALLBACK_NAMES = [["indexes"], ["uniques"], ["checks"], ["foreignKeys"]] as const;

        test.each(CALLBACK_NAMES)("the %s callback returning null → 'must return an array', naming that callback and 't'", (callbackName) => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ [callbackName]: () => null }));

            expect(error.message).toContain(`the ${callbackName} callback of 't' must return an array`);
            expect(error.tableName).toBe("t");
            expect(error.columnName).toBeNull();
        });

        test.each(CALLBACK_NAMES)("%s returning a plain object is refused the same way", (callbackName) => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ [callbackName]: () => ({}) }));

            expect(error.message).toContain(`the ${callbackName} callback of 't' must return an array`);
        });

        test("indexes returning a bare index() declaration, not wrapped in an array, is refused", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ indexes: (reference) => index(reference.email) }));

            expect(error.message).toContain("the indexes callback of 't' must return an array");
        });

        test("uniques returning a bare unique() declaration is refused", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ uniques: (reference) => unique(reference.email) }));

            expect(error.message).toContain("the uniques callback of 't' must return an array");
        });

        test("checks returning a bare check() declaration is refused", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ checks: (reference) => check("n", reference.loginCount.gt(0)) }));

            expect(error.message).toContain("the checks callback of 't' must return an array");
        });

        test("foreignKeys returning a bare foreignKey().references() declaration is refused", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({
                foreignKeys: (reference) => foreignKey(reference.userId).references(() => [users.id]),
            }));

            expect(error.message).toContain("the foreignKeys callback of 't' must return an array");
        });

        test("a callback returning undefined is refused — an omitted callback is fine, a callback that returns nothing is not", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ indexes: () => undefined }));

            expect(error.message).toContain("the indexes callback of 't' must return an array");
        });
    });

    describe("an error raised inside a callback propagates as its own — never wrapped, never re-attributed to the table", () => {
        test("a helper refusal inside uniques keeps the helper's phrase and its null attribution, not the callback's", () => {
            const error = captureSchemaDefinitionError(() => resolver.resolve({ uniques: (reference) => [unique(reference.email, reference.email)] }));

            expect(error.message).toContain("unique() names the column 'email' twice — list each column once");
            expect(error.message).not.toContain("callback of 't'");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("an error of another class thrown inside indexes reaches the caller as the same object", () => {
            const raised = new RangeError("raised inside the indexes callback");

            expect(captureThrown(() => resolveUntyped({ indexes: () => { throw raised; } }))).toBe(raised);
        });
    });

    describe("every item must be the declaration class the callback exists for", () => {
        test("indexes given unique() → 'must return index() declarations — item 1 is not one'", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ indexes: (reference) => [unique(reference.email)] }));

            expect(error.message).toContain("the indexes callback of 't' must return index() declarations — item 1 is not one");
            expect(error.tableName).toBe("t");
            expect(error.columnName).toBeNull();
        });

        test("uniques given index() → 'must return unique() declarations — item 1 is not one'", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ uniques: (reference) => [index(reference.email)] }));

            expect(error.message).toContain("the uniques callback of 't' must return unique() declarations — item 1 is not one");
        });

        test("checks given a string → 'must return check() declarations — item 1 is not one'", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ checks: () => ["t_login_positive"] }));

            expect(error.message).toContain("the checks callback of 't' must return check() declarations — item 1 is not one");
        });

        test("checks given a check-shaped plain object is not one — only the declaration class counts", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ checks: (reference) => [{ name: "n", condition: reference.loginCount.gt(0) }] }));

            expect(error.message).toContain("must return check() declarations — item 1 is not one");
        });

        test("foreignKeys given a bare foreignKey(t.userId) → '… declarations — item 1 has no references()'", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ foreignKeys: (reference) => [foreignKey(reference.userId)] }));

            expect(error.message).toContain(
                "the foreignKeys callback of 't' must return foreignKey(...).references(...) declarations — item 1 has no references()"
            );
        });

        test("foreignKeys given unique() → '… declarations — item 1 is not one'", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ foreignKeys: (reference) => [unique(reference.email)] }));

            expect(error.message).toContain("the foreignKeys callback of 't' must return foreignKey(...).references(...) declarations — item 1 is not one");
        });

        test("a bare step in the indexes callback says 'is not one', never 'has no references()' — that hint is the foreignKeys callback's", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ indexes: (reference) => [foreignKey(reference.userId)] }));

            expect(error.message).toContain("the indexes callback of 't' must return index() declarations — item 1 is not one");
            expect(error.message).not.toContain("references()");
        });

        test("positions are 1-based and count past the good items — a wrong second item is 'item 2'", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ indexes: (reference) => [index(reference.email), unique(reference.email)] }));

            expect(error.message).toContain("item 2 is not one");
        });

        test("a bare step after a complete foreign key is 'item 2 has no references()'", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({
                foreignKeys: (reference) => [foreignKey(reference.userId).references(() => [users.id]), foreignKey(reference.teamId)],
            }));

            expect(error.message).toContain("item 2 has no references()");
        });

        test("a null item is not one", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ uniques: () => [null] }));

            expect(error.message).toContain("the uniques callback of 't' must return unique() declarations — item 1 is not one");
        });
    });

    describe("every declaration may only use the table's own columns — judged by alias", () => {
        test("index(other.col) → 'the indexes callback of 't' may only use its own columns — item 1 references 'other''", () => {
            const error = captureSchemaDefinitionError(() => resolver.resolve({ indexes: () => [index(other.col)] }));

            expect(error.message).toContain("the indexes callback of 't' may only use its own columns — item 1 references 'other'");
            expect(error.tableName).toBe("t");
            expect(error.columnName).toBeNull();
        });

        test("a foreign column reached through where() is refused the same way", () => {
            const error = captureSchemaDefinitionError(() => resolver.resolve({ indexes: (reference) => [index(reference.email).where(other.col.eq(1))] }));

            expect(error.message).toContain("the indexes callback of 't' may only use its own columns — item 1 references 'other'");
        });

        test("a foreign column reached through include() is refused the same way", () => {
            const error = captureSchemaDefinitionError(() => resolver.resolve({ indexes: (reference) => [index(reference.email).include(other.col)] }));

            expect(error.message).toContain("the indexes callback of 't' may only use its own columns — item 1 references 'other'");
        });

        test("unique(other.col) → 'the uniques callback …'", () => {
            const error = captureSchemaDefinitionError(() => resolver.resolve({ uniques: () => [unique(other.col)] }));

            expect(error.message).toContain("the uniques callback of 't' may only use its own columns — item 1 references 'other'");
        });

        test("a foreign column beside an own column in unique() is still refused", () => {
            const error = captureSchemaDefinitionError(() => resolver.resolve({ uniques: (reference) => [unique(reference.email, other.col)] }));

            expect(error.message).toContain("the uniques callback of 't' may only use its own columns — item 1 references 'other'");
        });

        test("check('n', other.col.gt(0)) → 'the checks callback …'", () => {
            const error = captureSchemaDefinitionError(() => resolver.resolve({ checks: () => [check("n", other.col.gt(0))] }));

            expect(error.message).toContain("the checks callback of 't' may only use its own columns — item 1 references 'other'");
        });

        test("a check comparing an own column to a foreign one references the foreign alias", () => {
            const error = captureSchemaDefinitionError(() => resolver.resolve({ checks: (reference) => [check("n", reference.loginCount.gt(other.col))] }));

            expect(error.message).toContain("the checks callback of 't' may only use its own columns — item 1 references 'other'");
        });

        test("foreignKey(other.col).references(…) → 'the foreignKeys callback …'", () => {
            const error = captureSchemaDefinitionError(() => resolver.resolve({ foreignKeys: () => [foreignKey(other.col).references(() => [users.id])] }));

            expect(error.message).toContain("the foreignKeys callback of 't' may only use its own columns — item 1 references 'other'");
        });

        test("an alias of the table itself is foreign — index(alias(t, 't2').email) references 't2'", () => {
            const error = captureSchemaDefinitionError(() => resolver.resolve({ indexes: (reference) => [index(alias(reference, "t2").email)] }));

            expect(error.message).toContain("the indexes callback of 't' may only use its own columns — item 1 references 't2'");
        });

        test("a shared-schema table's column is foreign here even though it is a real declared table", () => {
            const error = captureSchemaDefinitionError(() => resolver.resolve({ indexes: () => [index(users.email)] }));

            expect(error.message).toContain("item 1 references 'users'");
        });

        test("ownership is judged before naming — a foreign column under a 64-byte .name() reports the ownership", () => {
            const error = captureSchemaDefinitionError(() => resolver.resolve({ indexes: () => [index(other.col).name("a".repeat(64))] }));

            expect(error.message).toContain("may only use its own columns — item 1 references 'other'");
            expect(error.message).not.toContain("64 bytes");
        });

        test("the position counts past the good items — a foreign second index is 'item 2'", () => {
            const error = captureSchemaDefinitionError(() => resolver.resolve({ indexes: (reference) => [index(reference.email), index(other.col)] }));

            expect(error.message).toContain("item 2 references 'other'");
        });
    });

    describe("through table(), the resolved constraints land on the definition with their names", () => {
        test("every kind resolves end to end, generated and explicit names alike", () => {
            const declared = table("t", {
                id: serial().primaryKey(),
                email: text(),
                teamId: integer(),
                loginCount: integer(),
            }, {
                indexes: (reference) => [index(reference.email), index(reference.teamId, reference.email.lower()).name("t_team_lower")],
                uniques: (reference) => [unique(reference.teamId, reference.email)],
                checks: (reference) => [check("t_login_positive", reference.loginCount.gt(0))],
                foreignKeys: (reference) => [foreignKey(reference.teamId).references(() => [teams.id], { onUpdate: "restrict" })],
            });

            expect(declared.$definition.indexes.map((resolved) => resolved.name)).toEqual(["t_email_idx", "t_team_lower"]);
            expect(declared.$definition.uniqueConstraints.map((resolved) => resolved.name)).toEqual(["t_team_id_email_key"]);
            expect(declared.$definition.checkConstraints.map((resolved) => resolved.name)).toEqual(["t_login_positive"]);
            expect(declared.$definition.foreignKeys.map((resolved) => [resolved.name, resolved.onUpdate])).toEqual([["t_team_id_fkey", "restrict"]]);
        });

        test("the final reference's columns are its own — the provisional reference's column objects do not survive", () => {
            let provisionalEmail: unknown;
            const declared = table("t", { email: text() }, {
                indexes: (reference) => { provisionalEmail = reference.email; return [index(reference.email)]; },
            });

            expect(provisionalEmail).toBeInstanceOf(Expression);
            expect(declared.email).not.toBe(provisionalEmail);
            expect(declared.$definition.indexes[0]?.items[0]?.expression).toEqual({ kind: "column", table: "t", column: "email", property: "email" });
        });
    });
});
