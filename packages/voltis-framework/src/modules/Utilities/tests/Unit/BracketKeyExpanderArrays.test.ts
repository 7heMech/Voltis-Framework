import { describe, expect, test } from "bun:test";

import { BracketKeyExpander } from "#voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";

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

    describe("the `[]` append marker builds an array of objects (`a[][b]` — the Rails/PHP `tags[][key]` shape)", () => {
        // A distinct code path from the explicit `a[0][b]` index form: an empty
        // append marker creates a NEW array element each time, and a trailing
        // named segment makes each appended element an object. These pin the
        // append cursor AND the array→object child decision across successive
        // appends — an empty append marker whose element is an object.

        test("`a[][b]` alone appends a single object element", () => {
            const result = expand([["a[][b]", "1"]]);

            expect(Array.isArray(result.a)).toBe(true);
            expect(result).toEqual({ a: [{ b: "1" }] });
        });

        test("`a[][b]` then `a[][c]` — two appends land at indices 0 and 1 as SEPARATE objects, never clobbering index 0", () => {
            // The load-bearing case: the append cursor must advance, so the two
            // named fields end up in distinct elements rather than merged into one
            // object or overwriting the same slot.
            const result = expand([
                ["a[][b]", "1"],
                ["a[][c]", "2"],
            ]);

            const array = result.a as unknown[];

            expect(Array.isArray(array)).toBe(true);
            expect(array.length).toBe(2);
            expect(result).toEqual({ a: [{ b: "1" }, { c: "2" }] });
        });

        test("`a[][b]` twice with the SAME key still produces two elements — `[]` always appends a fresh object, it never merges", () => {
            const result = expand([
                ["a[][b]", "1"],
                ["a[][b]", "2"],
            ]);

            expect((result.a as unknown[]).length).toBe(2);
            expect(result).toEqual({ a: [{ b: "1" }, { b: "2" }] });
        });

        test("three successive appends produce a dense, ordered three-element array", () => {
            const result = expand([
                ["a[][b]", "1"],
                ["a[][b]", "2"],
                ["a[][b]", "3"],
            ]);

            expect((result.a as unknown[]).length).toBe(3);
            expect(result).toEqual({ a: [{ b: "1" }, { b: "2" }, { b: "3" }] });
        });

        test("contrast: an EXPLICIT index (`a[0][b]` then `a[0][c]`) targets one element and merges the fields — the opposite of the append marker", () => {
            // Pins the distinction the append form must not blur: `[0]` names the
            // same slot twice, so both fields land in a single object; `[]` would
            // have produced two.
            const result = expand([
                ["a[0][b]", "1"],
                ["a[0][c]", "2"],
            ]);

            expect(result).toEqual({ a: [{ b: "1", c: "2" }] });
        });
    });

    describe("a leading bracket produces a top-level array under the empty-string root key", () => {
        test("`[0]` becomes `{ '': ['x'] }` — the empty root segment keys a real array", () => {
            const result = expand([["[0]", "x"]]);

            expect(Array.isArray(result[""])).toBe(true);
            expect(result).toEqual({ "": ["x"] });
        });
    });

    describe("canonical-index boundary: a multi-digit index with no leading zero IS a real array index", () => {
        // The counterpart to the leading-zero coercion cases (owned by the Conflicts suite): a
        // canonical multi-digit segment like `10` stays a genuine array index, so the engine's
        // "no leading zero" rule never over-rejects an ordinary index.
        test("`a[10]` keys a real array (a canonical multi-digit index, never coerced to an object)", () => {
            const result = expand([["a[10]", "x"]]);

            expect(Array.isArray(result.a)).toBe(true);
            expect(result).toEqual({ a: ["x"] });
        });
    });
});
