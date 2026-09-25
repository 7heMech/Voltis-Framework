import { describe, expect, test } from "bun:test";

import { IndexDefinition } from "@voltis/modules/Database/Schema/Constraints/IndexDefinition";
import { IndexMethod } from "@voltis/modules/Database/Types/IndexMethod";
import { NullPlacement } from "@voltis/modules/Database/Query/Ast/NullPlacement";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import { SortDirection } from "@voltis/modules/Database/Query/Ast/SortDirection";
import { alias } from "@voltis/modules/Database/Schema/Helpers/alias";
import { excluded } from "@voltis/modules/Database/Query/Helpers/excluded";
import { index } from "@voltis/modules/Database/Schema/Helpers/index";
import { users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { ConstraintColumnReference } from "@voltis/modules/Database/Schema/Types/ConstraintColumnReference";
import type { IndexItem } from "@voltis/modules/Database/Schema/Constraints/IndexDefinition";

/**
 * `index(...)` records facts and nothing else: nodes, never the column
 * objects; the aliases every item referenced, so the table can judge
 * ownership later; and the steps' settings. Every refusal here is
 * pinned by a phrase only its own guard emits — several guards share
 * the `SchemaDefinitionError` class and a bare "it threw" would pass
 * for the wrong one. Ownership and naming are the resolver's and are
 * not judged here.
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
 * The adversarial inputs below are exactly the shapes the types refuse,
 * so each is forced past them once, here, rather than with a cast at
 * every call site.
 */
function forcedIndexItem(value: unknown): IndexItem
{
    return value as IndexItem;
}

function forcedColumn(value: unknown): ConstraintColumnReference
{
    return value as ConstraintColumnReference;
}

function forcedCondition(value: unknown): BooleanExpression<string, boolean, boolean | null>
{
    return value as BooleanExpression<string, boolean, boolean | null>;
}

function forcedMethod(value: string): IndexMethod
{
    return value as IndexMethod;
}

const EMAIL_NODE = { kind: "column", table: "users", column: "email", property: "email" } as const;
const CREATED_AT_NODE = { kind: "column", table: "users", column: "created_at", property: "createdAt" } as const;
const NAME_NODE = { kind: "column", table: "users", column: "name", property: "name" } as const;
const PLAN_NODE = { kind: "column", table: "users", column: "plan", property: "plan" } as const;
const LOWER_EMAIL_NODE = { kind: "function", name: "lower", arguments: [EMAIL_NODE] } as const;

const INDEX_ENCRYPTED_REFUSAL = "ciphertext is random per write, so an index over it serves no lookup";

/**
 * The ordered-column forms and the direction and null placement each
 * records — typed as a tuple list so the expected values keep their
 * literal types rather than widening to `string`.
 */
const ORDERED_FORMS: readonly (readonly [string, () => IndexItem, SortDirection, NullPlacement | null])[] = [
    ["desc()", (): IndexItem => users.createdAt.desc(), SortDirection.Descending, null],
    ["asc()", (): IndexItem => users.createdAt.asc(), SortDirection.Ascending, null],
    ["desc().nullsFirst()", (): IndexItem => users.createdAt.desc().nullsFirst(), SortDirection.Descending, NullPlacement.First],
    ["asc().nullsLast()", (): IndexItem => users.createdAt.asc().nullsLast(), SortDirection.Ascending, NullPlacement.Last],
];

describe("IndexDefinition", () => {
    describe("index() records the declaration's facts", () => {
        test("a single column records one plain item, the column's alias, and every setting at its default", () => {
            const declaration = index(users.email);

            expect(declaration).toBeInstanceOf(IndexDefinition);
            expect(declaration.items).toEqual([{ expression: EMAIL_NODE, direction: null, nulls: null }]);
            expect(declaration.referencedAliases).toEqual(["users"]);
            expect(declaration.isUnique).toBe(false);
            expect(declaration.method).toBe(IndexMethod.Btree);
            expect(declaration.method).toBe("btree");
            expect(declaration.condition).toBeNull();
            expect(declaration.includedColumns).toEqual([]);
            expect(declaration.explicitName).toBeNull();
        });

        test("an item records the column NODE, never the column object it was built from", () => {
            const declaration = index(users.email);

            expect(declaration.items[0]?.expression).not.toBe(users.email);
            expect(declaration.items[0]?.expression).toBe(users.email.node);
        });

        test.each(ORDERED_FORMS)("an ordered column %s keeps its direction and null placement on the item", (_form, buildItem, expectedDirection, expectedNulls) => {
            const declaration = index(buildItem());

            expect(declaration.items).toEqual([{ expression: CREATED_AT_NODE, direction: expectedDirection, nulls: expectedNulls }]);
        });

        test("an expression over the table records its function node with the column as the argument", () => {
            const declaration = index(users.email.lower());

            expect(declaration.items).toEqual([{ expression: LOWER_EMAIL_NODE, direction: null, nulls: null }]);
            expect(declaration.referencedAliases).toEqual(["users"]);
        });

        test("mixed items — a column, an ordered column and an expression — keep their declaration order", () => {
            const declaration = index(users.email, users.createdAt.desc(), users.email.lower());

            expect(declaration.items).toEqual([
                { expression: EMAIL_NODE, direction: null, nulls: null },
                { expression: CREATED_AT_NODE, direction: "desc", nulls: null },
                { expression: LOWER_EMAIL_NODE, direction: null, nulls: null },
            ]);
        });

        test("aliases merge across items in first-seen order and de-duplicate — ownership is the resolver's, so a foreign alias is recorded, not refused", () => {
            const secondUsers = alias(users, "u");

            expect(index(users.email, users.name).referencedAliases).toEqual(["users"]);
            expect(index(users.email, secondUsers.name).referencedAliases).toEqual(["users", "u"]);
            expect(index(secondUsers.name, users.email, secondUsers.email).referencedAliases).toEqual(["u", "users"]);
        });
    });

    describe("every step returns a NEW declaration and leaves its receiver untouched", () => {
        test.each([
            ["unique", (declaration: IndexDefinition): IndexDefinition => declaration.unique()],
            ["using", (declaration: IndexDefinition): IndexDefinition => declaration.using(IndexMethod.Gin)],
            ["where", (declaration: IndexDefinition): IndexDefinition => declaration.where(users.plan.eq("pro"))],
            ["include", (declaration: IndexDefinition): IndexDefinition => declaration.include(users.name)],
            ["name", (declaration: IndexDefinition): IndexDefinition => declaration.name("users_email_lookup")],
        ])("%s() returns a new object", (_stepName, applyStep) => {
            const base = index(users.email);
            const stepped = applyStep(base);

            expect(stepped).toBeInstanceOf(IndexDefinition);
            expect(stepped).not.toBe(base);
        });

        test("the receiver's facts are unchanged after every step has run over it", () => {
            const base = index(users.email);

            base.unique();
            base.using(IndexMethod.Gin);
            base.where(users.plan.eq("pro"));
            base.include(users.name);
            base.name("users_email_lookup");

            expect(base.items).toEqual([{ expression: EMAIL_NODE, direction: null, nulls: null }]);
            expect(base.referencedAliases).toEqual(["users"]);
            expect(base.isUnique).toBe(false);
            expect(base.method).toBe(IndexMethod.Btree);
            expect(base.condition).toBeNull();
            expect(base.includedColumns).toEqual([]);
            expect(base.explicitName).toBeNull();
        });

        test("the steps compose: each carries every fact the earlier ones recorded", () => {
            const condition = users.plan.eq("pro");
            const declaration = index(users.email)
                .unique()
                .using(IndexMethod.Gin)
                .where(condition)
                .include(users.name)
                .name("users_pro_email_idx");

            expect(declaration.items).toEqual([{ expression: EMAIL_NODE, direction: null, nulls: null }]);
            expect(declaration.isUnique).toBe(true);
            expect(declaration.method).toBe("gin");
            expect(declaration.condition).toBe(condition);
            expect(declaration.includedColumns).toEqual([NAME_NODE]);
            expect(declaration.explicitName).toBe("users_pro_email_idx");
        });
    });

    describe("unique() on an index", () => {
        test("marks the index unique and changes nothing else", () => {
            const declaration = index(users.email).unique();

            expect(declaration.isUnique).toBe(true);
            expect(declaration.method).toBe(IndexMethod.Btree);
            expect(declaration.condition).toBeNull();
            expect(declaration.explicitName).toBeNull();
        });
    });

    describe("using() on an index", () => {
        test("records a method given as its string literal", () => {
            expect(index(users.email).using("gin").method).toBe("gin");
        });

        test("records a method given through the IndexMethod object", () => {
            expect(index(users.email).using(IndexMethod.Brin).method).toBe("brin");
        });

        test.each(Object.values(IndexMethod))("every IndexMethod member is accepted — %s", (method) => {
            expect(index(users.email).using(method).method).toBe(method);
        });

        test("a method outside the Postgres set is refused, naming what was received", () => {
            const error = captureSchemaDefinitionError(() => index(users.email).using(forcedMethod("hnsw")));

            expect(error.message).toContain("using() takes one of btree, gin, gist, hash or brin — received 'hnsw'");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("the vocabulary is case-sensitive: 'BTREE' is not the method 'btree'", () => {
            const error = captureSchemaDefinitionError(() => index(users.email).using(forcedMethod("BTREE")));

            expect(error.message).toContain("using() takes one of btree, gin, gist, hash or brin — received 'BTREE'");
        });

        test("an empty string is refused through the same guard, echoed as ''", () => {
            const error = captureSchemaDefinitionError(() => index(users.email).using(forcedMethod("")));

            expect(error.message).toContain("using() takes one of btree, gin, gist, hash or brin — received ''");
        });
    });

    describe("where() on an index", () => {
        test("records the condition as the expression object itself — the resolver reads its node — and merges its aliases", () => {
            const condition = users.plan.eq("pro");
            const declaration = index(users.email).where(condition);

            expect(declaration.condition).toBe(condition);
            expect(declaration.condition?.node).toEqual({
                kind: "binary",
                operator: "=",
                left: PLAN_NODE,
                right: expect.objectContaining({ kind: "bind", value: "pro" }),
            });
            expect(declaration.referencedAliases).toEqual(["users"]);
        });

        test("a condition over another alias adds that alias to the declaration — recorded here, refused by the resolver", () => {
            const secondUsers = alias(users, "u");
            const declaration = index(users.email).where(secondUsers.plan.eq("pro"));

            expect(declaration.referencedAliases).toEqual(["users", "u"]);
        });

        test.each([
            ["true", true],
            ["a string", "plan = 'pro'"],
            ["null", null],
            ["undefined", undefined],
            ["an expression-shaped plain object", { node: { kind: "binary" }, referencedAliases: ["users"] }],
        ])("a condition that is not an expression is refused — %s", (_label, condition) => {
            const error = captureSchemaDefinitionError(() => index(users.email).where(forcedCondition(condition)));

            expect(error.message).toContain("where() takes a boolean expression");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });
    });

    describe("include() on an index", () => {
        test("records the column's node and merges its alias", () => {
            const declaration = index(users.email).include(users.name);

            expect(declaration.includedColumns).toEqual([NAME_NODE]);
            expect(declaration.referencedAliases).toEqual(["users"]);
        });

        test("an included column of another alias adds that alias — ownership is judged by the resolver", () => {
            const declaration = index(users.email).include(alias(users, "u").name);

            expect(declaration.includedColumns).toEqual([{ kind: "column", table: "u", column: "name", property: "name" }]);
            expect(declaration.referencedAliases).toEqual(["users", "u"]);
        });

        test("a second include() appends after the first, in call order", () => {
            const declaration = index(users.email).include(users.name).include(users.plan);

            expect(declaration.includedColumns).toEqual([NAME_NODE, PLAN_NODE]);
        });

        test("include() with no column is refused", () => {
            const error = captureSchemaDefinitionError(() => index(users.email).include());

            expect(error.message).toContain("include() needs at least one column");
        });

        test("include() takes plain columns — a computed expression is refused", () => {
            const error = captureSchemaDefinitionError(() => index(users.email).include(forcedColumn(users.email.lower())));

            expect(error.message).toContain("include() takes plain columns — received an expression");
        });

        test("a column listed twice in one include() is refused, naming the column", () => {
            const error = captureSchemaDefinitionError(() => index(users.email).include(users.name, users.name));

            expect(error.message).toContain("include() names the column 'name' twice — list each column once");
        });

        test("an encrypted column cannot be included — ciphertext serves no lookup", () => {
            const error = captureSchemaDefinitionError(() => index(users.email).include(forcedColumn(users.journal)));

            expect(error.message).toContain(`include() cannot include the encrypted column 'journal' — ${INDEX_ENCRYPTED_REFUSAL}`);
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("the encrypted refusal is by family, not by type: an encrypted jsonb column is refused the same way, naming it", () => {
            const error = captureSchemaDefinitionError(() => index(users.email).include(forcedColumn(users.profile)));

            expect(error.message).toContain(`include() cannot include the encrypted column 'profile' — ${INDEX_ENCRYPTED_REFUSAL}`);
        });
    });

    describe("name() on an index", () => {
        test("records the explicit name", () => {
            expect(index(users.email).name("users_email_lookup").explicitName).toBe("users_email_lookup");
        });

        test("an empty name is refused", () => {
            const error = captureSchemaDefinitionError(() => index(users.email).name(""));

            expect(error.message).toContain("name() takes a non-empty identifier without NUL characters");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("a name containing NUL is refused", () => {
            const nameWithNul = "a\x00b";

            expect(nameWithNul.charCodeAt(1)).toBe(0);

            const error = captureSchemaDefinitionError(() => index(users.email).name(nameWithNul));

            expect(error.message).toContain("name() takes a non-empty identifier without NUL characters");
        });

        test("only emptiness and NUL are refused: DEL, a surrogate pair, a lone surrogate and a combining sequence are recorded verbatim", () => {
            const nameWithDel = "a\x7Fb";

            expect(nameWithDel.charCodeAt(1)).toBe(0x7f);

            for (const name of [nameWithDel, "idx_\u{1F642}", "idx_\uD800", "cafe\u0301_idx"])
            {
                expect(index(users.email).name(name).explicitName).toBe(name);
            }
        });

        test("a name over Postgres's 63-byte identifier limit constructs here — the limit is the resolver's", () => {
            const sixtyFourBytes = "a".repeat(64);

            expect(index(users.email).name(sixtyFourBytes).explicitName).toBe(sixtyFourBytes);
        });
    });

    describe("index() refuses a declaration it cannot record", () => {
        test("index() with no item is refused", () => {
            const error = captureSchemaDefinitionError(() => index());

            expect(error.message).toContain("index() needs at least one column or expression");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test.each([
            ["a string", "email"],
            ["a number", 42],
            ["null", null],
            ["undefined", undefined],
            ["a plain object", {}],
        ])("an item that is neither a column, an expression nor an ordered column is refused by its 1-based position — %s after a good item", (_label, item) => {
            const error = captureSchemaDefinitionError(() => index(users.email, forcedIndexItem(item)));

            expect(error.message).toContain("index() takes columns, expressions and ordered columns — item 2 is none of these");
        });

        test("a bad first item is reported as item 1", () => {
            const error = captureSchemaDefinitionError(() => index(forcedIndexItem("email"), users.email));

            expect(error.message).toContain("index() takes columns, expressions and ordered columns — item 1 is none of these");
        });

        test("an encrypted column cannot be indexed — ciphertext serves no lookup", () => {
            const error = captureSchemaDefinitionError(() => index(forcedIndexItem(users.journal)));

            expect(error.message).toContain(`index() cannot include the encrypted column 'journal' — ${INDEX_ENCRYPTED_REFUSAL}`);
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("a plain item beside an encrypted one does not smuggle it through — the encrypted column is still named", () => {
            const error = captureSchemaDefinitionError(() => index(users.email, forcedIndexItem(users.journal)));

            expect(error.message).toContain(`index() cannot include the encrypted column 'journal' — ${INDEX_ENCRYPTED_REFUSAL}`);
        });

        test("an encrypted expression that is not a column reference is labelled by its position, since it has no column name to give", () => {
            const error = captureSchemaDefinitionError(() => index(forcedIndexItem(excluded(users.journal))));

            expect(error.message).toContain(`index() cannot include the encrypted column 'item 1' — ${INDEX_ENCRYPTED_REFUSAL}`);
        });
    });
});
