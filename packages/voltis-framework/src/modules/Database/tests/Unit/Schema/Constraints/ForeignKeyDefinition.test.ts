import { describe, expect, test } from "bun:test";

import { ForeignKeyDefinition } from "@voltis/modules/Database/Schema/Constraints/ForeignKeyDefinition";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import { teams, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { ForeignKeyTargetThunk } from "@voltis/modules/Database/Schema/Constraints/ForeignKeyDefinition";
import type { ReferentialActionFacts } from "@voltis/modules/Database/Schema/Types/ReferentialActionFacts";

/**
 * `ForeignKeyDefinition` is the completed composite key: four fields
 * recorded by its constructor, and one step, `name()`. It is
 * constructed here directly — the way `foreignKey(...).references(...)`
 * constructs it — so the cases read the fields as recorded, and the
 * thunk is proved uncalled by a counter rather than by faith.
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

const USER_ID_NODE = { kind: "column", table: "memberships", column: "user_id", property: "userId" } as const;
const TEAM_ID_NODE = { kind: "column", table: "memberships", column: "team_id", property: "teamId" } as const;

const CASCADE_AND_DEFERRED: ReferentialActionFacts = { onDelete: "cascade", onUpdate: null, deferrable: "initially deferred" };

function countedTarget(): { readonly target: ForeignKeyTargetThunk; calls(): number }
{
    let thunkCalls = 0;

    return {
        target: (): readonly { readonly $table: string; readonly $column: string }[] => {
            thunkCalls += 1;

            return [users.id, teams.id];
        },
        calls: (): number => thunkCalls,
    };
}

describe("ForeignKeyDefinition", () => {
    describe("the constructor records the four fields", () => {
        test("columns, target, actions and explicit name are recorded as given, and the target stays uncalled", () => {
            const counted = countedTarget();
            const definition = new ForeignKeyDefinition([USER_ID_NODE, TEAM_ID_NODE], counted.target, CASCADE_AND_DEFERRED, null);

            expect(definition.columns).toEqual([USER_ID_NODE, TEAM_ID_NODE]);
            expect(definition.target).toBe(counted.target);
            expect(counted.calls()).toBe(0);
            expect(definition.actions).toEqual({ onDelete: "cascade", onUpdate: null, deferrable: "initially deferred" });
            expect(definition.explicitName).toBeNull();
        });

        test("an explicit name given to the constructor is recorded", () => {
            const definition = new ForeignKeyDefinition([USER_ID_NODE], countedTarget().target, CASCADE_AND_DEFERRED, "memberships_user_fkey");

            expect(definition.explicitName).toBe("memberships_user_fkey");
        });

        test("the target is the very thunk given — calling it later yields the referenced columns exactly once per call", () => {
            const counted = countedTarget();
            const definition = new ForeignKeyDefinition([USER_ID_NODE, TEAM_ID_NODE], counted.target, CASCADE_AND_DEFERRED, null);

            expect(definition.target()).toEqual([users.id, teams.id]);
            expect(counted.calls()).toBe(1);
        });
    });

    describe("name() on a foreign key", () => {
        test("returns a NEW definition carrying the name and keeping the columns, the target and the actions", () => {
            const counted = countedTarget();
            const base = new ForeignKeyDefinition([USER_ID_NODE, TEAM_ID_NODE], counted.target, CASCADE_AND_DEFERRED, null);
            const named = base.name("memberships_user_team_fkey");

            expect(named).toBeInstanceOf(ForeignKeyDefinition);
            expect(named).not.toBe(base);
            expect(named.explicitName).toBe("memberships_user_team_fkey");
            expect(named.columns).toEqual([USER_ID_NODE, TEAM_ID_NODE]);
            expect(named.target).toBe(counted.target);
            expect(named.actions).toEqual({ onDelete: "cascade", onUpdate: null, deferrable: "initially deferred" });
            expect(counted.calls()).toBe(0);
        });

        test("the receiver is untouched, and a second name() replaces the first on its own new definition", () => {
            const base = new ForeignKeyDefinition([USER_ID_NODE], countedTarget().target, CASCADE_AND_DEFERRED, null);
            const first = base.name("first_fkey");
            const second = first.name("second_fkey");

            expect(base.explicitName).toBeNull();
            expect(first.explicitName).toBe("first_fkey");
            expect(second.explicitName).toBe("second_fkey");
        });

        test("an empty name is refused", () => {
            const base = new ForeignKeyDefinition([USER_ID_NODE], countedTarget().target, CASCADE_AND_DEFERRED, null);
            const error = captureSchemaDefinitionError(() => base.name(""));

            expect(error.message).toContain("name() takes a non-empty identifier without NUL characters");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("a name containing NUL is refused", () => {
            const nameWithNul = "a\x00b";

            expect(nameWithNul.charCodeAt(1)).toBe(0);

            const base = new ForeignKeyDefinition([USER_ID_NODE], countedTarget().target, CASCADE_AND_DEFERRED, null);
            const error = captureSchemaDefinitionError(() => base.name(nameWithNul));

            expect(error.message).toContain("name() takes a non-empty identifier without NUL characters");
        });

        test("only emptiness and NUL are refused: DEL, a surrogate pair, a lone surrogate and a combining sequence are recorded verbatim", () => {
            const nameWithDel = "a\x7Fb";

            expect(nameWithDel.charCodeAt(1)).toBe(0x7f);

            const base = new ForeignKeyDefinition([USER_ID_NODE], countedTarget().target, CASCADE_AND_DEFERRED, null);

            for (const name of [nameWithDel, "fkey_\u{1F642}", "fkey_\uD800", "cafe\u0301_fkey"])
            {
                expect(base.name(name).explicitName).toBe(name);
            }
        });

        test("a name over Postgres's 63-byte identifier limit constructs here — the limit is the resolver's", () => {
            const sixtyFourBytes = "a".repeat(64);
            const base = new ForeignKeyDefinition([USER_ID_NODE], countedTarget().target, CASCADE_AND_DEFERRED, null);

            expect(base.name(sixtyFourBytes).explicitName).toBe(sixtyFourBytes);
        });
    });
});
