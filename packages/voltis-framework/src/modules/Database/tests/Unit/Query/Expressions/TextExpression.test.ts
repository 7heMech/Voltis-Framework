import { describe, expect, test } from "bun:test";

import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { genRandomUuid } from "@voltis/modules/Database/Query/Helpers/genRandomUuid";
import { users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import { uuidv7 } from "@voltis/modules/Database/Query/Helpers/uuidv7";

/**
 * The text family. Its one piece of real logic is LIKE escaping: the
 * three convenience patterns take a caller's string as data, so every
 * metacharacter in it has to be escaped or `startsWith("100%")` would
 * silently match far more than it was asked for.
 */

function captureQueryBuildError(work: () => unknown): QueryBuildError
{
    try
    {
        work();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(QueryBuildError);

        return thrown as QueryBuildError;
    }

    throw new Error("expected the call to throw QueryBuildError, but it returned");
}

/** The bound pattern of a `like`-shaped condition, so the escaping table can read one value per row. */
function boundPatternOf(condition: { readonly node: unknown }): unknown
{
    const node = condition.node as { readonly right: { readonly value: unknown } };

    return node.right.value;
}

describe("TextExpression", () => {
    describe("the raw pattern operators pass the caller's pattern through untouched", () => {
        test.each([
            ["like", "like", (pattern: string): { readonly node: unknown } => users.email.like(pattern)],
            ["notLike", "not like", (pattern: string): { readonly node: unknown } => users.email.notLike(pattern)],
            ["ilike", "ilike", (pattern: string): { readonly node: unknown } => users.email.ilike(pattern)],
            ["notIlike", "not ilike", (pattern: string): { readonly node: unknown } => users.email.notIlike(pattern)],
            ["regex", "~", (pattern: string): { readonly node: unknown } => users.email.regex(pattern)],
            ["iregex", "~*", (pattern: string): { readonly node: unknown } => users.email.iregex(pattern)],
        ])("%s emits %p and binds the pattern verbatim — metacharacters are the caller's own", (_label, operator, build) => {
            const condition = build("a%_b");

            expect(condition.node).toMatchObject({ operator });
            expect(boundPatternOf(condition)).toBe("a%_b");
        });
    });

    describe("the convenience patterns escape the caller's text as DATA", () => {
        test.each([
            ["startsWith", "ada", "ada%"],
            ["startsWith", "100%", "100\\%%"],
            ["startsWith", "a_b", "a\\_b%"],
            ["startsWith", "back\\slash", "back\\\\slash%"],
            ["startsWith", "", "%"],
            ["endsWith", "ada", "%ada"],
            ["endsWith", "%x", "%\\%x"],
            ["endsWith", "", "%"],
            ["contains", "ada", "%ada%"],
            ["contains", "_y", "%\\_y%"],
            ["contains", "%_\\", "%\\%\\_\\\\%"],
            ["contains", "", "%%"],
        ])("%s(%p) binds %p", (verb, input, expected) => {
            const byVerb: Record<string, (value: string) => { readonly node: unknown }> = {
                startsWith: (value) => users.email.startsWith(value),
                endsWith: (value) => users.email.endsWith(value),
                contains: (value) => users.email.contains(value),
            };

            expect(boundPatternOf(byVerb[verb](input))).toBe(expected);
        });

        test("every escaped pattern still rides the plain like operator — the escaping is in the VALUE, never the text", () => {
            expect(users.email.startsWith("100%").node).toMatchObject({ operator: "like" });
        });

        test("a surrogate pair survives escaping unchanged — it holds no metacharacter", () => {
            expect(boundPatternOf(users.email.contains("\u{1F642}"))).toBe("%\u{1F642}%");
        });
    });

    describe("uuid is text with no pattern operators", () => {
        // The lens leaves these members off a uuid reference, so the
        // runtime shape is what reaches them; the compile-time half is
        // pinned with the other operator matrices.
        const uuidColumn = users.externalId as never as Record<string, (pattern: string) => unknown>;

        test.each([
            ["like", (): unknown => uuidColumn["like"]("a%")],
            ["ilike", (): unknown => uuidColumn["ilike"]("a%")],
            ["startsWith", (): unknown => uuidColumn["startsWith"]("a")],
            ["contains", (): unknown => uuidColumn["contains"]("a")],
            ["regex", (): unknown => uuidColumn["regex"]("^a")],
        ])("%s is refused on a uuid column, pointing at the operator that does work", (_label, work) => {
            const error = captureQueryBuildError(work);

            expect(error.message).toContain("pattern operators are not available on a uuid column — a uuid is not text; compare it with eq");
        });

        test("equality and membership still work — the refusal is about patterns, not about the column", () => {
            expect(users.externalId.eq("0189d1c0-0000-7000-8000-000000000000").node).toMatchObject({ operator: "=" });
            expect(users.externalId.in(["0189d1c0-0000-7000-8000-000000000000"]).node).toMatchObject({ kind: "in_list" });
        });
    });

    describe("the uuid-minting helpers", () => {
        test.each([
            ["genRandomUuid", "gen_random_uuid", "genRandomUuid", (): { readonly node: ExpressionNode; readonly $as: string | null; readonly family: ColumnFamily } => genRandomUuid()],
            ["uuidv7", "uuidv7", "uuidv7", (): { readonly node: ExpressionNode; readonly $as: string | null; readonly family: ColumnFamily } => uuidv7()],
        ])("%s() emits the zero-argument function %p under the default key %p", (_label, functionName, defaultKey, build) => {
            const expression = build();

            expect(expression.node).toMatchObject({ kind: "function", name: functionName });
            expect(expression.node.kind === "function" && expression.node.arguments).toEqual([]);
            expect(expression.$as).toBe(defaultKey);
            expect(expression.family).toBe(ColumnFamily.Text);
        });

        test("both are never-null — the server always mints a value", () => {
            expect(genRandomUuid().isNeverNull).toBe(true);
            expect(uuidv7().isNeverNull).toBe(true);
        });

        test("neither carries pattern operators, exactly as a uuid column does not", () => {
            const error = captureQueryBuildError(() => (genRandomUuid() as never as { like(pattern: string): unknown }).like("a%"));

            expect(error.message).toContain("pattern operators are not available on a uuid column");
        });
    });

    describe("the text functions", () => {
        test.each([
            ["lower", "lower", (): { readonly node: unknown } => users.email.lower()],
            ["upper", "upper", (): { readonly node: unknown } => users.email.upper()],
            ["trim", "trim", (): { readonly node: unknown } => users.email.trim()],
        ])("%s() emits the %p function over the column", (_label, functionName, build) => {
            expect(build().node).toMatchObject({ kind: "function", name: functionName });
        });

        test("length() is numeric, so it composes with the numeric operators", () => {
            expect(users.email.length().family).toBe(ColumnFamily.Numeric);
        });

        test("concat() takes a value or an expression and keeps the text family", () => {
            expect(users.email.concat("!").family).toBe(ColumnFamily.Text);
            expect(users.email.concat(users.name as never).referencedAliases).toEqual(["users"]);
        });

        test("toTsVector() casts its configuration under regconfig and takes the column as the second argument", () => {
            expect(users.email.toTsVector("english").node).toEqual({
                kind: "function",
                name: "to_tsvector",
                arguments: [
                    { kind: "bind", value: "english", castTo: { kind: "sql_type", typeName: "regconfig", schemaName: null, isUserDefined: false, isArray: false } },
                    { kind: "column", table: "users", column: "email", property: "email" },
                ],
            });
        });

        test("toTsVector() refuses an empty configuration — the session default would silently take over", () => {
            expect(captureQueryBuildError(() => users.email.toTsVector("")).message)
                .toContain("toTsVector() needs a non-empty text search configuration name");
        });
    });
});
