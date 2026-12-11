import { describe, expect, test } from "bun:test";

import { ConstraintDeferrability } from "#voltis/modules/Database/Types/ConstraintDeferrability";
import { ForeignKeyAction } from "#voltis/modules/Database/Types/ForeignKeyAction";
import { ForeignKeyColumnsStep } from "#voltis/modules/Database/Schema/Constraints/ForeignKeyColumnsStep";
import { ForeignKeyDefinition } from "#voltis/modules/Database/Schema/Constraints/ForeignKeyDefinition";
import { SchemaDefinitionError } from "#voltis/modules/Database/Errors/SchemaDefinitionError";
import { alias } from "#voltis/modules/Database/Schema/Helpers/alias";
import { foreignKey } from "#voltis/modules/Database/Schema/Helpers/foreignKey";
import { memberships, teams, users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { ConstraintColumnReference } from "#voltis/modules/Database/Schema/Types/ConstraintColumnReference";
import type { ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { ForeignKeyTargetThunk } from "#voltis/modules/Database/Schema/Constraints/ForeignKeyDefinition";
import type { ReferenceOptions } from "#voltis/modules/Database/Schema/Types/ReferenceOptions";

/**
 * `foreignKey(...columns)` is the half-declared key: it records the
 * referencing columns through the shared plain-column rules and waits
 * for `references()` to complete it. The step's column checks and the
 * `references()` argument checks are pinned here, each by a phrase
 * only its own guard emits; the referential-action vocabulary is the
 * shared resolver's, so one case pins that the wiring reaches it.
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
function forcedColumn(value: unknown): ConstraintColumnReference
{
    return value as ConstraintColumnReference;
}

function forcedTarget(value: unknown): ForeignKeyTargetThunk
{
    return value as ForeignKeyTargetThunk;
}

function forcedOptions(value: unknown): ReferenceOptions
{
    return value as ReferenceOptions;
}

const USER_ID_NODE = { kind: "column", table: "memberships", column: "user_id", property: "userId" } as const;
const TEAM_ID_NODE = { kind: "column", table: "memberships", column: "team_id", property: "teamId" } as const;

const FOREIGN_KEY_ENCRYPTED_REFUSAL = "ciphertext is random per write, so a foreign key over it matches nothing";

describe("ForeignKeyColumnsStep", () => {
    describe("foreignKey() records the referencing columns", () => {
        test("two columns record both nodes in declaration order", () => {
            const step = foreignKey(memberships.userId, memberships.teamId);

            expect(step).toBeInstanceOf(ForeignKeyColumnsStep);
            expect(step.columns).toEqual([USER_ID_NODE, TEAM_ID_NODE]);
        });

        test("a column records its NODE, never the column object", () => {
            const step = foreignKey(memberships.userId);

            expect(step.columns[0]).not.toBe(memberships.userId);
            expect<ExpressionNode | undefined>(step.columns[0]).toBe(memberships.userId.node);
        });

        test("a column reached through another alias is recorded under that alias — ownership is the resolver's to refuse", () => {
            const step = foreignKey(alias(memberships, "m").userId);

            expect(step.columns).toEqual([{ kind: "column", table: "m", column: "user_id", property: "userId" }]);
        });
    });

    describe("foreignKey() refuses a column list it cannot record", () => {
        test("foreignKey() with no column is refused", () => {
            const error = captureSchemaDefinitionError(() => foreignKey());

            expect(error.message).toContain("foreignKey() needs at least one column");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("a computed expression is refused — a foreign key takes plain columns", () => {
            const error = captureSchemaDefinitionError(() => foreignKey(forcedColumn(users.email.lower())));

            expect(error.message).toContain("foreignKey() takes plain columns — received an expression");
        });

        test("a column given by its name string is refused, described as what it is", () => {
            const error = captureSchemaDefinitionError(() => foreignKey(forcedColumn("userId")));

            expect(error.message).toContain("foreignKey() takes plain columns — received a string");
        });

        test("a column listed twice is refused, naming the column by its property", () => {
            const error = captureSchemaDefinitionError(() => foreignKey(memberships.userId, memberships.userId));

            expect(error.message).toContain("foreignKey() names the column 'userId' twice — list each column once");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("an encrypted column is refused — a foreign key over ciphertext matches nothing", () => {
            const error = captureSchemaDefinitionError(() => foreignKey(forcedColumn(users.journal)));

            expect(error.message).toContain(`foreignKey() cannot include the encrypted column 'journal' — ${FOREIGN_KEY_ENCRYPTED_REFUSAL}`);
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("a plain column beside an encrypted one does not smuggle it through — the encrypted column is still named", () => {
            const error = captureSchemaDefinitionError(() => foreignKey(users.teamId, forcedColumn(users.journal)));

            expect(error.message).toContain(`foreignKey() cannot include the encrypted column 'journal' — ${FOREIGN_KEY_ENCRYPTED_REFUSAL}`);
        });
    });

    describe("references() completes the key", () => {
        test("returns a ForeignKeyDefinition carrying the columns, the thunk UNCALLED, the given actions and no explicit name", () => {
            let thunkCalls = 0;
            const target: ForeignKeyTargetThunk = () => {
                thunkCalls += 1;

                return [users.id, teams.id];
            };
            const definition = foreignKey(memberships.userId, memberships.teamId).references(target, {
                onDelete: "cascade",
                deferrable: "initially deferred",
            });

            expect(definition).toBeInstanceOf(ForeignKeyDefinition);
            expect(definition.columns).toEqual([USER_ID_NODE, TEAM_ID_NODE]);
            expect(definition.target).toBe(target);
            expect(thunkCalls).toBe(0);
            expect(definition.actions).toEqual({ onDelete: "cascade", onUpdate: null, deferrable: "initially deferred" });
            expect(definition.explicitName).toBeNull();
        });

        test("with the options omitted every action records null — the server's own defaults", () => {
            const definition = foreignKey(memberships.userId).references(() => [users.id]);

            expect(definition.actions).toEqual({ onDelete: null, onUpdate: null, deferrable: null });
        });

        test("the actions given through the ForeignKeyAction and ConstraintDeferrability objects are recorded as their literals", () => {
            const definition = foreignKey(memberships.userId).references(() => [users.id], {
                onDelete: ForeignKeyAction.SetNull,
                onUpdate: ForeignKeyAction.Restrict,
                deferrable: ConstraintDeferrability.InitiallyImmediate,
            });

            expect(definition.actions).toEqual({ onDelete: "set null", onUpdate: "restrict", deferrable: "initially immediate" });
        });

        test("the step is unchanged after references() — it can complete a second key over the same columns", () => {
            const step = foreignKey(memberships.userId, memberships.teamId);
            const first = step.references(() => [users.id, teams.id], { onDelete: "cascade" });
            const second = step.references(() => [users.id, teams.id]);

            expect(step.columns).toEqual([USER_ID_NODE, TEAM_ID_NODE]);
            expect(first).not.toBe(second);
            expect(first.actions.onDelete).toBe("cascade");
            expect(second.actions.onDelete).toBeNull();
        });

        test("a target that is not a thunk is refused, describing what was received — a string", () => {
            const error = captureSchemaDefinitionError(() => foreignKey(memberships.userId).references(forcedTarget("users.id")));

            expect(error.message).toContain("references() takes a thunk returning the referenced columns — received string");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("a target that is not a thunk is refused, describing what was received — undefined", () => {
            const error = captureSchemaDefinitionError(() => foreignKey(memberships.userId).references(forcedTarget(undefined)));

            expect(error.message).toContain("references() takes a thunk returning the referenced columns — received undefined");
        });

        test.each([
            ["an array of columns, unwrapped", [users.id], "object"],
            ["a plain object", {}, "object"],
            ["a number", 42, "number"],
        ])("a target that is not a thunk is refused by its typeof — %s", (_label, target, expectedTypeName) => {
            const error = captureSchemaDefinitionError(() => foreignKey(memberships.userId).references(forcedTarget(target)));

            expect(error.message).toContain(`references() takes a thunk returning the referenced columns — received ${expectedTypeName}`);
        });

        /*
         * `typeof null` is `"object"`, so a guard that echoes the typeof
         * alone would describe null as an object — the one non-thunk the
         * caller could not tell apart from a real object by that report.
         * The guard names null outright; a real object still reads
         * `received object` in the table above.
         */
        test("Regression: null in place of the thunk is refused as null, not as the object its typeof reports", () => {
            const error = captureSchemaDefinitionError(() => foreignKey(memberships.userId).references(forcedTarget(null)));

            expect(error.message).toContain("references() takes a thunk returning the referenced columns — received null");
            expect(error.message).not.toContain("received object");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("an onUpdate outside the referential-action vocabulary is refused through the shared vocabulary guard", () => {
            const error = captureSchemaDefinitionError(() =>
                foreignKey(memberships.userId).references(() => [users.id], forcedOptions({ onUpdate: "bogus" }))
            );

            expect(error.message).toContain(
                "references() takes onDelete and onUpdate of 'cascade', 'restrict', 'set null', 'set default' or 'no action' — received 'bogus'"
            );
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("a deferrable outside its vocabulary is refused through the shared vocabulary guard", () => {
            const error = captureSchemaDefinitionError(() =>
                foreignKey(memberships.userId).references(() => [users.id], forcedOptions({ deferrable: "later" }))
            );

            expect(error.message).toContain("references() takes deferrable of 'initially immediate' or 'initially deferred' — received 'later'");
        });

        test("the target is judged before the options: a non-thunk beside a bad action reports the target", () => {
            const error = captureSchemaDefinitionError(() =>
                foreignKey(memberships.userId).references(forcedTarget("users.id"), forcedOptions({ onDelete: "bogus" }))
            );

            expect(error.message).toContain("references() takes a thunk returning the referenced columns — received string");
            expect(error.message).not.toContain("received 'bogus'");
        });
    });
});
