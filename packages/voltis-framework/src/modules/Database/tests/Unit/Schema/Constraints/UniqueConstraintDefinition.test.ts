import { describe, expect, test } from "bun:test";

import { SchemaDefinitionError } from "#voltis/modules/Database/Errors/SchemaDefinitionError";
import { UniqueConstraintDefinition } from "#voltis/modules/Database/Schema/Constraints/UniqueConstraintDefinition";
import { alias } from "#voltis/modules/Database/Schema/Helpers/alias";
import { unique } from "#voltis/modules/Database/Schema/Helpers/unique";
import { users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { ConstraintColumnReference } from "#voltis/modules/Database/Schema/Types/ConstraintColumnReference";
import type { ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";

/**
 * `unique(...)` records column nodes and two settings, nothing more.
 * Its column checks are the shared plain-column rules, so each case
 * here pins that the `unique()` verb reaches them and carries its own
 * encrypted refusal; the naming and ownership of the constraint are
 * the table's. Every refusal is pinned by a phrase only its own guard
 * emits.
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

const TEAM_ID_NODE = { kind: "column", table: "users", column: "team_id", property: "teamId" } as const;
const EMAIL_NODE = { kind: "column", table: "users", column: "email", property: "email" } as const;

const UNIQUE_ENCRYPTED_REFUSAL = "ciphertext is random per write, so a unique constraint over it constrains nothing";

describe("UniqueConstraintDefinition", () => {
    describe("unique() records the declaration's facts", () => {
        test("two columns record both nodes in declaration order, with the settings at their defaults", () => {
            const declaration = unique(users.teamId, users.email);

            expect(declaration).toBeInstanceOf(UniqueConstraintDefinition);
            expect(declaration.columns).toEqual([TEAM_ID_NODE, EMAIL_NODE]);
            expect(declaration.nullsAreNotDistinct).toBe(false);
            expect(declaration.explicitName).toBeNull();
        });

        test("a column records its NODE, never the column object — the SQL name and the property both ride on it", () => {
            const declaration = unique(users.teamId);

            expect(declaration.columns[0]).not.toBe(users.teamId);
            expect<ExpressionNode | undefined>(declaration.columns[0]).toBe(users.teamId.node);
            expect(declaration.columns[0]?.column).toBe("team_id");
            expect(declaration.columns[0]?.property).toBe("teamId");
        });

        test("a column reached through another alias is recorded under that alias — ownership is the resolver's to refuse", () => {
            const declaration = unique(alias(users, "u").email);

            expect(declaration.columns).toEqual([{ kind: "column", table: "u", column: "email", property: "email" }]);
        });
    });

    describe("nullsNotDistinct()", () => {
        test("returns a NEW declaration with the setting on, keeping the columns and the name", () => {
            const base = unique(users.teamId, users.email).name("users_team_email_key");
            const declaration = base.nullsNotDistinct();

            expect(declaration).toBeInstanceOf(UniqueConstraintDefinition);
            expect(declaration).not.toBe(base);
            expect(declaration.nullsAreNotDistinct).toBe(true);
            expect(declaration.columns).toEqual([TEAM_ID_NODE, EMAIL_NODE]);
            expect(declaration.explicitName).toBe("users_team_email_key");
        });

        test("the receiver is untouched", () => {
            const base = unique(users.teamId);

            base.nullsNotDistinct();

            expect(base.nullsAreNotDistinct).toBe(false);
        });
    });

    describe("name() on a unique constraint", () => {
        test("returns a NEW declaration carrying the name and keeping nullsAreNotDistinct", () => {
            const base = unique(users.teamId, users.email).nullsNotDistinct();
            const declaration = base.name("users_team_email_key");

            expect(declaration).not.toBe(base);
            expect(declaration.explicitName).toBe("users_team_email_key");
            expect(declaration.nullsAreNotDistinct).toBe(true);
            expect(declaration.columns).toEqual([TEAM_ID_NODE, EMAIL_NODE]);
        });

        test("the receiver is untouched", () => {
            const base = unique(users.teamId);

            base.name("users_team_key");

            expect(base.explicitName).toBeNull();
        });

        test("an empty name is refused", () => {
            const error = captureSchemaDefinitionError(() => unique(users.teamId).name(""));

            expect(error.message).toContain("name() takes a non-empty identifier without NUL characters");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("a name containing NUL is refused", () => {
            const nameWithNul = "a\x00b";

            expect(nameWithNul.charCodeAt(1)).toBe(0);

            const error = captureSchemaDefinitionError(() => unique(users.teamId).name(nameWithNul));

            expect(error.message).toContain("name() takes a non-empty identifier without NUL characters");
        });

        test("only emptiness and NUL are refused: DEL, a surrogate pair, a lone surrogate and a combining sequence are recorded verbatim", () => {
            const nameWithDel = "a\x7Fb";

            expect(nameWithDel.charCodeAt(1)).toBe(0x7f);

            for (const name of [nameWithDel, "key_\u{1F642}", "key_\uD800", "cafe\u0301_key"])
            {
                expect(unique(users.teamId).name(name).explicitName).toBe(name);
            }
        });

        test("a name over Postgres's 63-byte identifier limit constructs here — the limit is the resolver's", () => {
            const sixtyFourBytes = "a".repeat(64);

            expect(unique(users.teamId).name(sixtyFourBytes).explicitName).toBe(sixtyFourBytes);
        });
    });

    describe("unique() refuses a column list it cannot record", () => {
        test("unique() with no column is refused", () => {
            const error = captureSchemaDefinitionError(() => unique());

            expect(error.message).toContain("unique() needs at least one column");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("a computed expression is refused — a unique constraint takes plain columns; an expression is a unique INDEX", () => {
            const error = captureSchemaDefinitionError(() => unique(forcedColumn(users.email.lower())));

            expect(error.message).toContain("unique() takes plain columns — received an expression");
        });

        test("a column given by its name string is refused, described as what it is", () => {
            const error = captureSchemaDefinitionError(() => unique(forcedColumn("email")));

            expect(error.message).toContain("unique() takes plain columns — received a string");
        });

        test("a column listed twice is refused, naming the column", () => {
            const error = captureSchemaDefinitionError(() => unique(users.email, users.email));

            expect(error.message).toContain("unique() names the column 'email' twice — list each column once");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("an encrypted column is refused — a unique constraint over ciphertext constrains nothing", () => {
            const error = captureSchemaDefinitionError(() => unique(forcedColumn(users.journal)));

            expect(error.message).toContain(`unique() cannot include the encrypted column 'journal' — ${UNIQUE_ENCRYPTED_REFUSAL}`);
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("a plain column beside an encrypted one does not smuggle it through — the encrypted column is still named", () => {
            const error = captureSchemaDefinitionError(() => unique(users.email, forcedColumn(users.journal)));

            expect(error.message).toContain(`unique() cannot include the encrypted column 'journal' — ${UNIQUE_ENCRYPTED_REFUSAL}`);
        });
    });
});
