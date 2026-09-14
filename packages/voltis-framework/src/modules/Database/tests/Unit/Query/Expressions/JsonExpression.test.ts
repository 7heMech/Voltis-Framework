import { describe, expect, test } from "bun:test";

import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";

/**
 * The JSON family carries two SQL types with very different operator
 * surfaces. `jsonb` has the lot; `json` has no equality, no ordering
 * and none of the containment, key or update operators — so a `json`
 * column refuses them by name and offers `toJsonb()` as the visible
 * way across.
 *
 * The other rule here is that a document is encoded ONCE, at the bind:
 * the driver sends a JavaScript array as a Postgres array literal, so
 * an unencoded `eq([])` compared against the empty OBJECT and matched
 * nothing.
 */

const JSONB_CAST = { kind: "sql_type", typeName: "jsonb", schemaName: null, isUserDefined: false, isArray: false };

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

/** The `json` column's surface as the runtime sees it — the lens types the refused members `never`, so the calls need the runtime shape. */
const jsonDocument = users.doc as never as {
    readonly supportsJsonbOperators: boolean;
    eq(value: unknown): unknown;
    ne(value: unknown): unknown;
    in(values: readonly unknown[]): unknown;
    notIn(values: readonly unknown[]): unknown;
    isDistinctFrom(value: unknown): unknown;
    isNotDistinctFrom(value: unknown): unknown;
    asc(): unknown;
    desc(): unknown;
    contains(value: unknown): unknown;
    containedBy(value: unknown): unknown;
    hasKey(key: string): unknown;
    hasAnyKey(keys: readonly string[]): unknown;
    hasAllKeys(keys: readonly string[]): unknown;
    pathExists(path: string): unknown;
    setField(key: string, value: unknown): unknown;
    setPath(path: readonly string[], value: unknown): unknown;
    merge(value: unknown): unknown;
    removeKey(key: string): unknown;
    removePath(path: readonly string[]): unknown;
    arrayLength(): { readonly node: unknown };
    field(key: string): { readonly node: unknown };
    path(...keys: readonly string[]): { readonly node: unknown };
    toJsonb(): { readonly node: unknown; contains(value: unknown): { readonly node: unknown } };
};

describe("JsonExpression", () => {
    describe("a whole document is encoded once, at the bind", () => {
        test("Regression: an ARRAY comparand is JSON-encoded and cast, so it compares against the array it is", () => {
            // Unencoded, the driver sent `[]` as the Postgres array
            // literal `{}` — the empty OBJECT — so "no tags" matched
            // nothing and a populated array raised 22P02.
            expect(users.meta.eq([] as never).node).toMatchObject({
                operator: "=",
                right: { kind: "bind", value: "[]", castTo: JSONB_CAST },
            });
        });

        test("an object comparand is encoded once, not re-serialised by the driver", () => {
            expect(users.meta.eq({ age: 1, tags: [] } as never).node).toMatchObject({
                right: { kind: "bind", value: "{\"age\":1,\"tags\":[]}" },
            });
        });

        test("a STRING comparand becomes the JSON string it stands for, never raw text", () => {
            expect(users.meta.eq("hello" as never).node).toMatchObject({ right: { kind: "bind", value: "\"hello\"" } });
        });

        test("in() binds one jsonb array of encoded documents", () => {
            expect(users.meta.in([{ age: 1 }, { age: 2 }] as never).node).toMatchObject({
                kind: "in_list",
                list: { kind: "bind", value: ["{\"age\":1}", "{\"age\":2}"] },
            });
        });

        test("a null comparand stays a plain SQL NULL bind — the JSON document `null` is a different thing", () => {
            expect(users.meta.isDistinctFrom(null).node).toMatchObject({ right: { kind: "bind", value: null, castTo: null } });
        });

        test("containment operators encode the same way", () => {
            expect(users.meta.contains({ age: 1 } as never).node).toMatchObject({
                operator: "@>",
                right: { kind: "bind", value: "{\"age\":1}", castTo: JSONB_CAST },
            });
        });
    });

    describe("descending into a document", () => {
        test("field() descends by one key, keeping the document as it is for a jsonb column", () => {
            expect(users.meta.field("age").node).toEqual({
                kind: "json_path",
                expression: { kind: "column", table: "users", column: "meta", property: "meta" },
                path: ["age"],
                asText: false,
            });
        });

        test("path() descends by several keys in order", () => {
            expect(users.meta.path("a", "b").node).toMatchObject({ path: ["a", "b"] });
        });

        test("path() with no key is refused — there is nothing to descend to", () => {
            expect(captureQueryBuildError(() => users.meta.path()).message).toContain("path() needs at least one key");
        });

        test("a json column's descent casts the document to jsonb first, so a leaf keeps its full comparison surface", () => {
            expect(jsonDocument.field("note").node).toMatchObject({
                kind: "json_path",
                expression: { kind: "cast", targetType: { typeName: "jsonb" } },
            });
        });
    });

    describe("a json column refuses what the type does not have", () => {
        test.each([
            ["eq", (): unknown => jsonDocument.eq({})],
            ["ne", (): unknown => jsonDocument.ne({})],
            ["in", (): unknown => jsonDocument.in([{}])],
            ["notIn", (): unknown => jsonDocument.notIn([{}])],
            ["isDistinctFrom", (): unknown => jsonDocument.isDistinctFrom({})],
            ["isNotDistinctFrom", (): unknown => jsonDocument.isNotDistinctFrom({})],
            ["asc", (): unknown => jsonDocument.asc()],
            ["desc", (): unknown => jsonDocument.desc()],
            ["contains", (): unknown => jsonDocument.contains({})],
            ["containedBy", (): unknown => jsonDocument.containedBy({})],
            ["hasKey", (): unknown => jsonDocument.hasKey("a")],
            ["hasAnyKey", (): unknown => jsonDocument.hasAnyKey(["a"])],
            ["hasAllKeys", (): unknown => jsonDocument.hasAllKeys(["a"])],
            ["pathExists", (): unknown => jsonDocument.pathExists("$.a")],
            ["setPath", (): unknown => jsonDocument.setPath(["a"], 1)],
            ["merge", (): unknown => jsonDocument.merge({})],
            ["removeKey", (): unknown => jsonDocument.removeKey("a")],
            ["removePath", (): unknown => jsonDocument.removePath(["a"])],
        ])("%s() is refused by name, naming the two ways across", (verb, work) => {
            const error = captureQueryBuildError(work);

            expect(error.message).toContain(`${verb}() is not available on a json column`);
            expect(error.message).toContain("the json type has no equality, ordering, containment, key or update operators");
            expect(error.message).toContain("declare the column jsonb(), or read it as jsonb with toJsonb()");
        });

        test("setField() refuses through setPath(), the seam it delegates to", () => {
            const error = captureQueryBuildError(() => jsonDocument.setField("a", 1));

            expect(error.message).toContain("setPath() is not available on a json column");
        });

        test("the jsonb column keeps every one of those members", () => {
            expect(users.meta.hasKey("age").node).toMatchObject({ operator: "?" });
            expect(users.meta.merge({ age: 1 } as never).node).toMatchObject({ operator: "||" });
        });
    });

    describe("what a json column DOES have", () => {
        test("arrayLength() emits the json function, while jsonb emits the jsonb one", () => {
            expect(jsonDocument.arrayLength().node).toMatchObject({ kind: "function", name: "json_array_length" });
            expect(users.meta.arrayLength().node).toMatchObject({ name: "jsonb_array_length" });
        });

        test("toJsonb() is the explicit cast, and its result carries the whole jsonb surface", () => {
            expect(jsonDocument.toJsonb().node).toEqual({
                kind: "cast",
                expression: { kind: "column", table: "users", column: "doc", property: "doc" },
                targetType: JSONB_CAST,
            });
            expect(jsonDocument.toJsonb().contains({}).node).toMatchObject({ operator: "@>" });
        });

        test("the two columns declare their surfaces at runtime, not only in the types", () => {
            expect((users.meta as never as { readonly supportsJsonbOperators: boolean }).supportsJsonbOperators).toBe(true);
            expect(jsonDocument.supportsJsonbOperators).toBe(false);
        });
    });

    describe("the update expressions", () => {
        test("setPath() and setField() emit jsonb_set over the document, the path and the new value", () => {
            const node = users.meta.setField("age", 5 as never).node as { readonly kind: string; readonly name: string; readonly arguments: readonly unknown[] };

            expect(node.kind).toBe("function");
            expect(node.name).toBe("jsonb_set");
            expect(node.arguments).toHaveLength(3);
            expect(node.arguments[0]).toMatchObject({ kind: "column", column: "meta" });
            expect(node.arguments[1]).toMatchObject({ kind: "bind", value: ["age"], castTo: { typeName: "text", isArray: true } });
        });

        test("setPath() binds the whole path as one text array, in order", () => {
            const node = users.meta.setPath(["a", "b"], 5 as never).node as { readonly arguments: readonly unknown[] };

            expect(node.arguments[1]).toMatchObject({ kind: "bind", value: ["a", "b"] });
        });

        test.each([
            ["setPath", (): unknown => users.meta.setPath([], 1 as never)],
            ["removePath", (): unknown => users.meta.removePath([])],
        ])("%s() with no key is refused", (verb, work) => {
            expect(captureQueryBuildError(work).message).toContain(`${verb}() needs at least one key`);
        });

        test("removeKey() and removePath() emit their own operators", () => {
            expect(users.meta.removeKey("age").node).toMatchObject({ operator: "-" });
            expect(users.meta.removePath(["a"]).node).toMatchObject({ operator: "#-" });
        });
    });

    describe("a leaf compares by the comparand's own runtime kind", () => {
        test.each([
            ["a number", 1, "numeric"],
            ["a string", "x", "text"],
            ["a boolean", true, "boolean"],
        ])("%s is lifted with to_jsonb under a %s cast, so the leaf compares as that type", (_label, value, typeName) => {
            expect(users.meta.field("age").eq(value as never).node).toMatchObject({
                right: {
                    kind: "function",
                    name: "to_jsonb",
                    arguments: [{ kind: "bind", value, castTo: { typeName } }],
                },
            });
        });

        test.each([
            ["an object", { a: 1 }, "{\"a\":1}"],
            ["an array", ["a"], "[\"a\"]"],
        ])("%s is encoded and cast to jsonb instead — it IS a document", (_label, value, encoded) => {
            expect(users.meta.field("tags").eq(value as never).node).toMatchObject({
                right: { kind: "bind", value: encoded, castTo: JSONB_CAST },
            });
        });

        test("a leaf's in() binds ONE jsonb array of encoded elements", () => {
            expect(users.meta.field("age").in([1, 2] as never).node).toMatchObject({
                list: { kind: "bind", value: ["1", "2"], castTo: { typeName: "jsonb", isArray: true } },
            });
        });

        test.each([
            ["gt", ">", (): { readonly node: unknown } => users.meta.field("age").gt(1 as never)],
            ["gte", ">=", (): { readonly node: unknown } => users.meta.field("age").gte(1 as never)],
            ["lt", "<", (): { readonly node: unknown } => users.meta.field("age").lt(1 as never)],
            ["lte", "<=", (): { readonly node: unknown } => users.meta.field("age").lte(1 as never)],
        ])("the ordered comparison %s() emits %p and casts the same way, so a leaf sorts as its own type", (_label, operator, build) => {
            expect(build().node).toMatchObject({
                operator,
                right: { name: "to_jsonb", arguments: [{ castTo: { typeName: "numeric" } }] },
            });
        });

        test("between() and notBetween() lift BOTH bounds the same way", () => {
            expect(users.meta.field("age").between(1 as never, 9 as never).node).toMatchObject({
                kind: "between",
                negated: false,
                low: { name: "to_jsonb", arguments: [{ kind: "bind", value: 1 }] },
                high: { name: "to_jsonb", arguments: [{ kind: "bind", value: 9 }] },
            });
            expect(users.meta.field("age").notBetween(1 as never, 9 as never).node).toMatchObject({ kind: "between", negated: true });
        });

        test("a null-safe comparison against null binds a plain SQL NULL — there is no document to lift", () => {
            expect(users.meta.field("age").isDistinctFrom(null as never).node).toMatchObject({
                right: { kind: "bind", value: null, castTo: null },
            });
        });

        test("isNull() needs no cast — it asks about the path, not about a value", () => {
            expect(users.meta.field("age").isNull().node).toMatchObject({
                kind: "unary",
                operator: "is null",
                operand: { kind: "json_path" },
            });
        });
    });

    describe("a document is data, never instructions", () => {
        test("an object literal whose '__proto__' key replaced its prototype is refused as a non-plain object", () => {
            // `{ __proto__: x }` in a literal sets the PROTOTYPE rather
            // than a key, so the value is no longer a plain object —
            // and the value domain admits plain objects alone.
            const error = captureQueryBuildError(() => users.meta.eq({ __proto__: { admin: true } } as never));

            expect(error.message).toContain("an instance of a class is not a database value");
        });

        test("a '__proto__' key placed as DATA is encoded as an ordinary key", () => {
            const document: Record<string, unknown> = {};

            Object.defineProperty(document, "__proto__", { value: { admin: true }, enumerable: true, writable: true, configurable: true });

            expect(users.meta.eq(document as never).node).toMatchObject({
                right: { kind: "bind", value: "{\"__proto__\":{\"admin\":true}}" },
            });
        });
    });
});
