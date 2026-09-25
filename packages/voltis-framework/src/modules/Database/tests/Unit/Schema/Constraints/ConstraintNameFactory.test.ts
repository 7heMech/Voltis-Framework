import { describe, expect, test } from "bun:test";

import { ConstraintNameFactory } from "@voltis/modules/Database/Schema/Constraints/ConstraintNameFactory";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import { users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";

/**
 * `ConstraintNameFactory` is the one naming site for indexes and
 * constraints: Postgres's own convention for generated names, and the
 * 63-byte identifier limit for generated and explicit names alike. The
 * limit is measured in UTF-8 BYTES — `.length` counts UTF-16 code
 * units, so a name of thirty `é` reads as 30 to `.length` and 60 to
 * the server. Every over-limit case here states its byte arithmetic in
 * the title, and every refusal is pinned by the phrase its own site
 * emits: a generated name's advice differs by kind and by where it was
 * declared — a column's own fact takes no name, so its refusal cannot
 * advise `.name()` — and an explicit name's refusal is a different
 * sentence again. Every refusal,
 * generated or explicit, carries the table the name belongs to as
 * `tableName` — the factory is handed it, since a bare name says
 * nothing about where it was written — and never a column.
 */

const GENERATED_LIMIT_PHRASE = "over Postgres's 63-byte identifier limit, so it would be truncated";
const EXPLICIT_LIMIT_PHRASE = "over Postgres's 63-byte identifier limit, so Postgres would truncate it; choose a shorter name";
const NAME_IT_EXPLICITLY = "name it explicitly with .name('…')";

/**
 * A column's own `unique()`, `index()` and `references()` per row: the
 * kind, the suffix its generated name ends in, the factory method, and
 * the advice its refusal must give instead of `.name()`.
 */
const COLUMN_FACTS = [
    [
        "unique constraint",
        "_key",
        (tableName: string, columnName: string): string => ConstraintNameFactory.uniqueOnColumn(tableName, columnName),
        "a column's own unique() cannot take a name, so declare the unique constraint in the table's uniques callback instead, " +
            "where .name('…') is available, or shorten the table or column name",
    ],
    [
        "index",
        "_idx",
        (tableName: string, columnName: string): string => ConstraintNameFactory.indexOnColumn(tableName, columnName),
        "a column's own index() cannot take a name, so declare the index in the table's indexes callback instead, " +
            "where .name('…') is available, or shorten the table or column name",
    ],
    [
        "foreign key",
        "_fkey",
        (tableName: string, columnName: string): string => ConstraintNameFactory.foreignKeyOnColumn(tableName, columnName),
        "a column's own references() or foreignId() cannot take a name, so declare the foreign key in the table's foreignKeys callback instead, " +
            "where .name('…') is available, or shorten the table or column name",
    ],
] as const;

/**
 * U+00E9 LATIN SMALL LETTER E WITH ACUTE, precomposed: one code
 * unit, two UTF-8 bytes.
 */
const E_ACUTE = "\u00E9";

/**
 * U+1F642 SLIGHTLY SMILING FACE: a surrogate pair, two code units,
 * four UTF-8 bytes.
 */
const SMILE = "\u{1F642}";

/**
 * `e` followed by U+0301 COMBINING ACUTE ACCENT: two code units, one
 * plus two UTF-8 bytes.
 */
const E_COMBINING = "e\u0301";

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

    throw new Error("expected the naming to throw SchemaDefinitionError, but it returned");
}

function utf8ByteLength(value: string): number
{
    return new TextEncoder().encode(value).byteLength;
}

describe("ConstraintNameFactory", () => {
    describe("generated names follow Postgres's own convention", () => {
        test("primaryKey('users') → 'users_pkey'", () => {
            expect(ConstraintNameFactory.primaryKey("users")).toBe("users_pkey");
        });

        test("unique('users', ['team_id', 'email']) → 'users_team_id_email_key' — the columns joined in order", () => {
            expect(ConstraintNameFactory.unique("users", ["team_id", "email"])).toBe("users_team_id_email_key");
        });

        test("index('users', ['team_id']) → 'users_team_id_idx'", () => {
            expect(ConstraintNameFactory.index("users", ["team_id"])).toBe("users_team_id_idx");
        });

        test("index labels join in order, so a column beside an expression label reads 'users_team_id_lower_idx'", () => {
            expect(ConstraintNameFactory.index("users", ["team_id", "lower"])).toBe("users_team_id_lower_idx");
        });

        test("foreignKey('users', ['team_id']) → 'users_team_id_fkey'", () => {
            expect(ConstraintNameFactory.foreignKey("users", ["team_id"])).toBe("users_team_id_fkey");
        });

        test("a composite foreign key joins both columns: 'memberships_user_id_team_id_fkey'", () => {
            expect(ConstraintNameFactory.foreignKey("memberships", ["user_id", "team_id"])).toBe("memberships_user_id_team_id_fkey");
        });
    });

    describe("indexLabel() is what an index item contributes to a generated name", () => {
        test("a column node contributes its SQL column name, not its property name", () => {
            expect(ConstraintNameFactory.indexLabel(users.teamId.node)).toBe("team_id");
        });

        test("a function node contributes the function's name", () => {
            expect(ConstraintNameFactory.indexLabel(users.email.lower().node)).toBe("lower");
            expect(ConstraintNameFactory.indexLabel(users.email.upper().node)).toBe("upper");
        });

        test("a binary node is 'expr'", () => {
            expect(ConstraintNameFactory.indexLabel(users.loginCount.plus(1).node)).toBe("expr");
        });

        test("a unary node is 'expr'", () => {
            expect(ConstraintNameFactory.indexLabel(users.loginCount.negate().node)).toBe("expr");
        });

        test("a cast node is 'expr' — the cast's inner column does not leak into the label", () => {
            const cast: ExpressionNode = {
                kind: "cast",
                expression: users.email.node,
                targetType: { kind: "sql_type", typeName: "text", schemaName: null, isUserDefined: false, isArray: false },
            };

            expect(ConstraintNameFactory.indexLabel(cast)).toBe("expr");
        });

        test("a bind node is 'expr'", () => {
            expect(ConstraintNameFactory.indexLabel({ kind: "bind", value: 1, castTo: null })).toBe("expr");
        });
    });

    describe("a generated primary key name is bounded at 63 bytes, with advice to shorten the table name", () => {
        test("58 ASCII characters + '_pkey' (5) = 63 bytes is accepted", () => {
            const name = ConstraintNameFactory.primaryKey("a".repeat(58));

            expect(utf8ByteLength(name)).toBe(63);
        });

        test("59 ASCII characters + '_pkey' = 64 bytes is refused, naming the kind, the byte count and the advice", () => {
            const tableName = "a".repeat(59);
            const error = captureSchemaDefinitionError(() => ConstraintNameFactory.primaryKey(tableName));

            expect(error.message).toContain(`the generated primary key name '${tableName}_pkey' is 64 bytes — ${GENERATED_LIMIT_PHRASE}; shorten the table name`);
            expect(error.tableName).toBe(tableName);
            expect(error.columnName).toBeNull();
        });
    });

    describe("the table-level generated kinds are bounded the same way, advising an explicit .name()", () => {
        test("unique: 57 ASCII + '_b_key' (6) = 63 bytes accepted; 58 → 64 refused as a 'unique constraint'", () => {
            expect(utf8ByteLength(ConstraintNameFactory.unique("a".repeat(57), ["b"]))).toBe(63);

            const error = captureSchemaDefinitionError(() => ConstraintNameFactory.unique("a".repeat(58), ["b"]));

            expect(error.message).toContain(`the generated unique constraint name '${"a".repeat(58)}_b_key' is 64 bytes — ${GENERATED_LIMIT_PHRASE}; ${NAME_IT_EXPLICITLY}`);
        });

        test("index: 57 ASCII + '_b_idx' (6) = 63 bytes accepted; 58 → 64 refused as an 'index'", () => {
            expect(utf8ByteLength(ConstraintNameFactory.index("a".repeat(57), ["b"]))).toBe(63);

            const error = captureSchemaDefinitionError(() => ConstraintNameFactory.index("a".repeat(58), ["b"]));

            expect(error.message).toContain(`the generated index name '${"a".repeat(58)}_b_idx' is 64 bytes — ${GENERATED_LIMIT_PHRASE}; ${NAME_IT_EXPLICITLY}`);
        });

        test("foreign key: 56 ASCII + '_b_fkey' (7) = 63 bytes accepted; 57 → 64 refused as a 'foreign key'", () => {
            expect(utf8ByteLength(ConstraintNameFactory.foreignKey("a".repeat(56), ["b"]))).toBe(63);

            const error = captureSchemaDefinitionError(() => ConstraintNameFactory.foreignKey("a".repeat(57), ["b"]));

            expect(error.message).toContain(`the generated foreign key name '${"a".repeat(57)}_b_fkey' is 64 bytes — ${GENERATED_LIMIT_PHRASE}; ${NAME_IT_EXPLICITLY}`);
        });

        test("the column list counts too — many short columns over a short table name overflow the same way", () => {
            const columns = Array.from({ length: 12 }, (_, position) => `col${position}`);
            const error = captureSchemaDefinitionError(() => ConstraintNameFactory.unique("t", columns));

            expect(error.message).toContain("the generated unique constraint name 't_col0_col1_");
            expect(error.message).toContain(`is ${utf8ByteLength(`t_${columns.join("_")}_key`)} bytes`);
        });

        test.each([
            ["unique constraint", (tableName: string): string => ConstraintNameFactory.unique(tableName, ["b"])],
            ["index", (tableName: string): string => ConstraintNameFactory.index(tableName, ["b"])],
            ["foreign key", (tableName: string): string => ConstraintNameFactory.foreignKey(tableName, ["b"])],
        ])("a generated %s refusal carries the table it was generated for as tableName, and no column", (kind, generate) => {
            const tableName = "a".repeat(60);
            const error = captureSchemaDefinitionError(() => generate(tableName));

            expect(error.message).toContain(`the generated ${kind} name '${tableName}_b_`);
            expect(error.tableName).toBe(tableName);
            expect(error.columnName).toBeNull();
        });
    });

    describe("a column's own unique(), index() and references() share the convention, but their refusal points at the table-level callback", () => {
        test("each names one column exactly as the table-level form does", () => {
            expect(ConstraintNameFactory.uniqueOnColumn("users", "email")).toBe("users_email_key");
            expect(ConstraintNameFactory.uniqueOnColumn("users", "email")).toBe(ConstraintNameFactory.unique("users", ["email"]));
            expect(ConstraintNameFactory.indexOnColumn("users", "email")).toBe("users_email_idx");
            expect(ConstraintNameFactory.indexOnColumn("users", "email")).toBe(ConstraintNameFactory.index("users", ["email"]));
            expect(ConstraintNameFactory.foreignKeyOnColumn("users", "team_id")).toBe("users_team_id_fkey");
            expect(ConstraintNameFactory.foreignKeyOnColumn("users", "team_id")).toBe(ConstraintNameFactory.foreignKey("users", ["team_id"]));
        });

        test.each(COLUMN_FACTS)("a %s on a column: 63 bytes is accepted, 64 is refused at the same boundary as the table-level form", (_kind, suffix, generate) => {
            const acceptedTableName = "a".repeat(63 - "_b".length - suffix.length);

            expect(utf8ByteLength(generate(acceptedTableName, "b"))).toBe(63);

            const error = captureSchemaDefinitionError(() => generate(`${acceptedTableName}a`, "b"));

            expect(error.message).toContain(`'${acceptedTableName}a_b${suffix}' is 64 bytes — ${GENERATED_LIMIT_PHRASE}`);
        });

        test.each(COLUMN_FACTS)("a %s on a column over the limit advises the table-level callback, never .name() on the column", (kind, suffix, generate, advice) => {
            const tableName = "a".repeat(64 - "_b".length - suffix.length);
            const error = captureSchemaDefinitionError(() => generate(tableName, "b"));

            expect(error.message).toContain(`the generated ${kind} name '${tableName}_b${suffix}' is 64 bytes — ${GENERATED_LIMIT_PHRASE}; ${advice}`);
            expect(error.message).not.toContain(NAME_IT_EXPLICITLY);
            expect(error.tableName).toBe(tableName);
            expect(error.columnName).toBeNull();
        });
    });

    describe("the limit counts UTF-8 bytes, never UTF-16 code units", () => {
        test("30 × 'é' (.length 30, 60 bytes) + '_pkey' (5) = 65 bytes is refused even though .length reads 35", () => {
            const tableName = E_ACUTE.repeat(30);

            expect(tableName.length).toBe(30);
            expect(utf8ByteLength(tableName)).toBe(60);

            const error = captureSchemaDefinitionError(() => ConstraintNameFactory.primaryKey(tableName));

            expect(error.message).toContain(`the generated primary key name '${tableName}_pkey' is 65 bytes`);
        });

        test("29 × 'é' (58 bytes) + '_pkey' (5) = 63 bytes is accepted — exactly at the limit", () => {
            const name = ConstraintNameFactory.primaryKey(E_ACUTE.repeat(29));

            expect(utf8ByteLength(name)).toBe(63);
        });

        test("15 × '🙂' (.length 30, 60 bytes) + '_pkey' (5) = 65 bytes is refused", () => {
            const tableName = SMILE.repeat(15);

            expect(tableName.length).toBe(30);
            expect(utf8ByteLength(tableName)).toBe(60);

            const error = captureSchemaDefinitionError(() => ConstraintNameFactory.primaryKey(tableName));

            expect(error.message).toContain(`'${tableName}_pkey' is 65 bytes`);
        });

        test("14 × '🙂' (56 bytes) + '_pkey' (5) = 61 bytes is accepted", () => {
            expect(utf8ByteLength(ConstraintNameFactory.primaryKey(SMILE.repeat(14)))).toBe(61);
        });

        test("a combining sequence 'e' + U+0301 counts 3 bytes: 20 × (60 bytes) + '_pkey' (5) = 65 is refused", () => {
            const tableName = E_COMBINING.repeat(20);

            expect(E_COMBINING.length).toBe(2);
            expect(utf8ByteLength(E_COMBINING)).toBe(3);

            const error = captureSchemaDefinitionError(() => ConstraintNameFactory.primaryKey(tableName));

            expect(error.message).toContain(`'${tableName}_pkey' is 65 bytes`);
        });

        test("19 × 'e' + U+0301 (57 bytes) + 'a' (1) + '_pkey' (5) = 63 bytes is accepted", () => {
            const name = ConstraintNameFactory.primaryKey(`${E_COMBINING.repeat(19)}a`);

            expect(utf8ByteLength(name)).toBe(63);
        });

        test("the combining sequence is measured as written, never normalised first — its NFC form would be one code point fewer", () => {
            expect(E_COMBINING.normalize("NFC").length).toBe(1);
            expect(utf8ByteLength(E_COMBINING.normalize("NFC"))).toBe(2);

            // 20 × NFC 'é' + '_pkey' would be 45 bytes and pass; the
            // decomposed form is refused, so no normalisation ran.
            const error = captureSchemaDefinitionError(() => ConstraintNameFactory.primaryKey(E_COMBINING.repeat(20)));

            expect(error.message).toContain("is 65 bytes");
        });

        test("a lone surrogate encodes as U+FFFD (3 bytes): 21 × '\\uD800' = 63 bytes is accepted, 22 × = 66 bytes is refused", () => {
            const loneSurrogate = "\uD800";

            expect(loneSurrogate.charCodeAt(0)).toBe(0xD800);
            expect(utf8ByteLength(loneSurrogate)).toBe(3);

            expect(ConstraintNameFactory.requireExplicitWithinLimit("index", loneSurrogate.repeat(21), "users")).toBe(loneSurrogate.repeat(21));

            const error = captureSchemaDefinitionError(() => ConstraintNameFactory.requireExplicitWithinLimit("index", loneSurrogate.repeat(22), "users"));

            expect(error.message).toContain("is 66 bytes");
        });
    });

    describe("requireExplicitWithinLimit() bounds an explicit .name() or check() name", () => {
        test("63 ASCII bytes is accepted and returned unchanged", () => {
            const name = "a".repeat(63);

            expect(ConstraintNameFactory.requireExplicitWithinLimit("index", name, "users")).toBe(name);
        });

        test("64 ASCII bytes on an index → 'the index name … is 64 bytes … choose a shorter name', carrying the declaring table as tableName and no column", () => {
            const name = "a".repeat(64);
            const error = captureSchemaDefinitionError(() => ConstraintNameFactory.requireExplicitWithinLimit("index", name, "users"));

            expect(error.message).toContain(`the index name '${name}' is 64 bytes — ${EXPLICIT_LIMIT_PHRASE}`);
            expect(error.message).not.toContain("generated");
            expect(error.tableName).toBe("users");
            expect(error.columnName).toBeNull();
        });

        test.each([
            ["unique constraint"],
            ["check constraint"],
            ["foreign key"],
        ])("the kind '%s' appears in its own message", (kind) => {
            const name = "a".repeat(64);
            const error = captureSchemaDefinitionError(() => ConstraintNameFactory.requireExplicitWithinLimit(kind, name, "users"));

            expect(error.message).toContain(`the ${kind} name '${name}' is 64 bytes`);
            expect(error.message).toContain(EXPLICIT_LIMIT_PHRASE);
        });

        test("the offending name is echoed verbatim — 16 × '🙂' (64 bytes) survives into the message", () => {
            const name = SMILE.repeat(16);
            const error = captureSchemaDefinitionError(() => ConstraintNameFactory.requireExplicitWithinLimit("index", name, "users"));

            expect(error.message).toContain(`the index name '${name}' is 64 bytes`);
        });

        test("15 × '🙂' (60 bytes) + 'abc' (3) = 63 bytes is accepted", () => {
            const name = `${SMILE.repeat(15)}abc`;

            expect(ConstraintNameFactory.requireExplicitWithinLimit("unique constraint", name, "users")).toBe(name);
        });

        test("the explicit refusal reads the byte count, not .length — 32 × 'é' is 64 bytes and .length 32", () => {
            const name = E_ACUTE.repeat(32);

            expect(name.length).toBe(32);

            const error = captureSchemaDefinitionError(() => ConstraintNameFactory.requireExplicitWithinLimit("check constraint", name, "users"));

            expect(error.message).toContain(`the check constraint name '${name}' is 64 bytes`);
        });
    });
});
