import { describe, expect, test } from "bun:test";

import { BracketKeyExpander } from "@voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";

// `BracketKeyExpander.expand(entries)` turns flat bracket-notation `[key, value]` tuples into a
// nested object / array tree. This file owns the ARRAY half of its grammar: the `[]` append marker,
// explicit `[n]` indices, ordering, per-index dedup, the dense collapse of sparse indices, the
// append cursor's interaction with explicit indices, nested arrays, huge indices, empty-string
// element values, and a leading bracket that produces a top-level array.
//
// Why each behaviour matters is encoded in the test names: arrays are OPT-IN via `[]` / `[n]` only
// (never implicit from duplicate bare keys — that is the HTTP Parameter Pollution array-confusion
// class the engine deliberately avoids), they materialise DENSE (no `undefined` holes a consumer
// would have to guard), and a huge index must never allocate a backing array (a denial-of-service
// guard that needs no explicit limit because indices map to values rather than slots).
//
// Scope guard — this file tests VALID digit indices and `[]` only, producing real arrays. The
// array→object coercion forced by a named segment (`a[0]` then `a[k]`), non-digit pseudo-indices
// (`a[1.5]`, `a[-1]`), malformed keys, limits, and File-leaf passthrough are owned by sibling
// files and are intentionally absent here.

// Build the expander once with engine defaults (maxDepth 16, maxFields 1000); none of the cases
// here approach either limit, so a shared instance keeps each test focused on array semantics.
const expander = new BracketKeyExpander();

function expand(entries: ReadonlyArray<readonly [string, unknown]>): Record<string, unknown>
{
    return expander.expand(entries);
}

describe("BracketKeyExpander array semantics", () => {
    describe("the `[]` append marker builds a real array", () => {
        test("a single `tags[]` occurrence yields a one-element real Array, not an object with a numeric key", () => {
            const result = expand([["tags[]", "a"]]);

            // Array.isArray is the path-unique signal: an object container `{ '0': 'a' }` would also
            // deep-equal-fail here, so we pin the array identity the materialise step must produce.
            expect(Array.isArray(result.tags)).toBe(true);
            expect(result).toEqual({ tags: ["a"] });
        });

        test("two `tags[]` occurrences append in encounter order to a real Array", () => {
            const result = expand([
                ["tags[]", "a"],
                ["tags[]", "b"],
            ]);

            expect(Array.isArray(result.tags)).toBe(true);
            expect(result).toEqual({ tags: ["a", "b"] });
        });

        test("an empty-string element value is preserved as a real array element, never dropped or coalesced to null", () => {
            const result = expand([["a[]", ""]]);

            expect(Array.isArray(result.a)).toBe(true);
            expect(result).toEqual({ a: [""] });
            // Pin the element identity: a length-1 array whose sole element is exactly "".
            expect((result.a as unknown[]).length).toBe(1);
            expect((result.a as unknown[])[0]).toBe("");
        });
    });

    describe("explicit `[n]` indices order by numeric value and collapse dense", () => {
        test("in-encounter-order indices produce an in-order array (`a[0]` then `a[1]`)", () => {
            const result = expand([
                ["a[0]", "x"],
                ["a[1]", "y"],
            ]);

            expect(Array.isArray(result.a)).toBe(true);
            expect(result).toEqual({ a: ["x", "y"] });
        });

        test("out-of-order indices sort by NUMERIC index, not encounter order (`a[1]` before `a[0]` still yields ['x','y'])", () => {
            const result = expand([
                ["a[1]", "y"],
                ["a[0]", "x"],
            ]);

            expect(result).toEqual({ a: ["x", "y"] });
        });

        test("three scrambled indices sort numerically into ['x','y','z'] (`a[2]`,`a[0]`,`a[1]`)", () => {
            const result = expand([
                ["a[2]", "z"],
                ["a[0]", "x"],
                ["a[1]", "y"],
            ]);

            expect(result).toEqual({ a: ["x", "y", "z"] });
        });

        test("per-index last-wins: a repeated `a[0]` keeps only the final value, leaving a one-element array", () => {
            const result = expand([
                ["a[0]", "x"],
                ["a[0]", "y"],
            ]);

            expect(result).toEqual({ a: ["y"] });
            expect((result.a as unknown[]).length).toBe(1);
        });

        test("Regression: sparse indices `a[2]` and `a[5]` collapse DENSE — two elements, no `undefined` holes", () => {
            const result = expand([
                ["a[2]", "x"],
                ["a[5]", "y"],
            ]);

            const array = result.a as unknown[];

            // The dense-collapse contract: gaps between explicit indices do NOT become array holes.
            // We pin length AND that neither slot is undefined — a hole-bearing implementation
            // (`new Array(6)` then assign) would have length 6 with four undefined holes and fail
            // every assertion below.
            expect(Array.isArray(array)).toBe(true);
            expect(array.length).toBe(2);
            expect(array[0]).not.toBeUndefined();
            expect(array[1]).not.toBeUndefined();
            expect(array).toEqual(["x", "y"]);
        });
    });

    describe("a huge explicit index never allocates a backing array (denial-of-service guard)", () => {
        test("`a[999999]` materialises to a single-element array, completing instantly without a giant allocation", () => {
            const start = performance.now();
            const result = expand([["a[999999]", "x"]]);
            const elapsedMilliseconds = performance.now() - start;

            // A naive `new Array(1000000)`-style implementation would either OOM or be measurably
            // slow; index→value mapping makes this O(1). The generous bound proves "no giant
            // allocation / no hang" without being flaky on a loaded CI box.
            expect(elapsedMilliseconds).toBeLessThan(500);
            expect(result).toEqual({ a: ["x"] });
            expect((result.a as unknown[]).length).toBe(1);
        });
    });

    describe("the `[]` append cursor cooperates with explicit `[n]` indices", () => {
        test("`a[]`,`a[2]`,`a[]` — the append cursor lands AFTER the highest explicit index, yielding ['x','y','z']", () => {
            const result = expand([
                ["a[]", "x"],
                ["a[2]", "y"],
                ["a[]", "z"],
            ]);

            // First `[]` takes index 0; explicit `[2]` pushes the cursor past index 2; the final
            // `[]` therefore lands at index 3. Numeric sort over keys {0,2,3} densifies to 3 elems.
            expect(result).toEqual({ a: ["x", "y", "z"] });
            expect((result.a as unknown[]).length).toBe(3);
        });

        test("`a[]` then explicit `a[0]` — the append takes index 0, the explicit `[0]` overwrites it (last-wins on the same slot)", () => {
            const result = expand([
                ["a[]", "x"],
                ["a[0]", "y"],
            ]);

            // Both target index 0: the append cursor starts at 0, so `a[]` writes slot 0, then the
            // explicit `a[0]` overwrites the same slot. The verified result is a single element.
            expect(result).toEqual({ a: ["y"] });
            expect((result.a as unknown[]).length).toBe(1);
        });
    });

    describe("nested array structures", () => {
        test("an array of objects: `items[0][sku]` and `items[1][sku]` yield two distinct object elements", () => {
            const result = expand([
                ["items[0][sku]", "A"],
                ["items[1][sku]", "B"],
            ]);

            expect(Array.isArray(result.items)).toBe(true);
            expect(result).toEqual({ items: [{ sku: "A" }, { sku: "B" }] });
        });

        test("an array of arrays: `a[0][0]` yields a real outer array whose element is a real inner array", () => {
            const result = expand([["a[0][0]", "x"]]);

            expect(Array.isArray(result.a)).toBe(true);
            expect(Array.isArray((result.a as unknown[])[0])).toBe(true);
            expect(result).toEqual({ a: [["x"]] });
        });
    });

    describe("a leading bracket produces a top-level array under the empty-string root key", () => {
        test("`[0]` becomes `{ '': ['x'] }` — the empty root segment keys a real array", () => {
            const result = expand([["[0]", "x"]]);

            expect(Array.isArray(result[""])).toBe(true);
            expect(result).toEqual({ "": ["x"] });
        });
    });

    describe("adversarial: leading-zero indices are kept as DISTINCT digit keys, not normalised by Number()", () => {
        test("`a[01]` and `a[1]` do NOT collide — both pass the digit test as distinct string keys, yielding a TWO-element array", () => {
            // The grammar's index test is `/^\d+$/`, which accepts "01" as a digit segment but keeps
            // it verbatim — it is NOT coerced to the canonical "1". So "01" and "1" are two separate
            // container keys and the dense materialise produces two elements, NOT one. Pinning both
            // the length and the exact ordering guards the engine's choice to store the literal digit
            // string rather than a Number-normalised index.
            const result = expand([
                ["a[01]", "x"],
                ["a[1]", "y"],
            ]);

            const array = result.a as unknown[];

            expect(Array.isArray(array)).toBe(true);
            expect(array.length).toBe(2);
            // Ordering is ["y","x"]: the canonical index key "1" (value "y") enumerates before the
            // non-canonical string key "01" (value "x"), and the stable numeric-tie sort preserves
            // that. Independent of encounter order — the reverse-order expansion below ties it down.
            expect(result).toEqual({ a: ["y", "x"] });
        });

        test("`a[1]` then `a[01]` (reverse encounter order) gives the SAME ['y','x'] — ordering is key-driven, not insertion-driven", () => {
            const result = expand([
                ["a[1]", "y"],
                ["a[01]", "x"],
            ]);

            expect(result).toEqual({ a: ["y", "x"] });
        });

        test("`a[00]` alone is a single digit key naming one slot, yielding a one-element array", () => {
            const result = expand([["a[00]", "x"]]);

            expect(Array.isArray(result.a)).toBe(true);
            expect((result.a as unknown[]).length).toBe(1);
            expect(result).toEqual({ a: ["x"] });
        });

        test("`a[00]` and `a[0]` are distinct digit keys — a two-element array ordered canonical-index-first ['y','x']", () => {
            const result = expand([
                ["a[00]", "x"],
                ["a[0]", "y"],
            ]);

            const array = result.a as unknown[];

            expect(array.length).toBe(2);
            expect(result).toEqual({ a: ["y", "x"] });
        });
    });
});
