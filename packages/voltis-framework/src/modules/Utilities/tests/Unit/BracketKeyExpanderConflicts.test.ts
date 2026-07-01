import { describe, expect, test } from "bun:test";

import { BracketKeyExpander } from "@voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";

// These tests pin the conflict-resolution contract of `BracketKeyExpander.expand()`: what
// happens when two entries disagree about the SHAPE of a node (array vs object, scalar vs
// container) or about its VALUE (the same key written twice). The engine resolves every such
// ambiguity leniently and deterministically — it never throws on a type conflict — using two
// rules that are easy to get subtly wrong and therefore worth nailing down precisely:
//
//   1. ARRAY → OBJECT COERCION. A node only stays an array while every non-`[]` segment that
//      keys it is a run of decimal digits. The moment a NAMED (non-digit) segment keys it, the
//      node coerces to a plain object and any numeric keys already placed survive as ordinary
//      string keys. This is what stops `a[0]&a[k]` from producing a half-array.
//   2. LAST-WRITE-WINS across the scalar ↔ container boundary. A later structural write
//      replaces an earlier scalar at the same path; a later scalar write replaces an earlier
//      container. Equal-shape repeats (a bare key written twice) also take the last value —
//      arrays are opt-in via `[]` / `[n]` ONLY, never implicit from duplicate plain keys (the
//      defence against array-type-confusion HTTP Parameter Pollution).
//
// Every "becomes an object not an array" case asserts `Array.isArray(...) === false` as the
// path-unique signal — a half-built array would still be `toEqual`-shaped like an object in
// some cases, so the isArray check is what actually pins the coercion branch.

// Single shared expander at default limits — these tests never approach maxDepth/maxFields, so
// one instance is correct and keeps each case focused on conflict semantics alone.
const expander: BracketKeyExpander = new BracketKeyExpander();

function expand(entries: ReadonlyArray<readonly [string, unknown]>): Record<string, unknown>
{
    return expander.expand(entries);
}

describe("BracketKeyExpander — array→object coercion when a named segment keys a numeric node", () =>
{
    test("a[0]=x then a[k]=y coerces the array to an object: numeric key survives as a string key, never an array", () =>
    {
        const result = expand([
            ["a[0]", "x"],
            ["a[k]", "y"],
        ]);

        // The named segment `k` cannot key an array, so the whole node is a plain object.
        expect(Array.isArray(result.a)).toBe(false);
        expect(result).toEqual({ a: { "0": "x", k: "y" } });
    });

    test("a[k]=y then a[0]=x produces the SAME object regardless of order — coercion is order-independent", () =>
    {
        // Reverse insertion order. JS reorders integer-like own keys ahead of string keys, so we
        // assert structural equality with `toEqual` (which ignores key order) rather than pinning
        // an enumeration order the runtime is free to choose.
        const result = expand([
            ["a[k]", "y"],
            ["a[0]", "x"],
        ]);

        expect(Array.isArray(result.a)).toBe(false);
        expect(result).toEqual({ a: { "0": "x", k: "y" } });
    });

    test("a[0]&a[1]&a[k] coerces once the named segment lands: all three become string keys of one object", () =>
    {
        // Two valid indices build an array first; the trailing named segment then coerces the
        // whole node — the previously-placed `0` and `1` are kept as ordinary string keys, not
        // dropped and not left as array elements.
        const result = expand([
            ["a[0]", "x"],
            ["a[1]", "y"],
            ["a[k]", "z"],
        ]);

        expect(Array.isArray(result.a)).toBe(false);
        expect(result).toEqual({ a: { "0": "x", "1": "y", k: "z" } });
    });
});

describe("BracketKeyExpander — non-canonical numeric segments are never array indices", () =>
{
    // Only a CANONICAL array index counts: a run of decimal digits with no leading zero (`0`, `1`,
    // `42` — never `01`, `00`). Anything else that merely *looks* numeric — a float, a sign,
    // scientific notation, a hex literal, or a leading-zero form — is a NAMED key and forces the
    // node to be a plain object. This mirrors the ECMAScript array-index rule (a key is an index
    // only if the string form of its integer value is the key itself); a leading-zero segment fails
    // it, so it must never silently produce a surprising multi-element array from distinct string keys.

    test("a[1.5]=x is a named key (a float is not a digit run): node is an object keyed '1.5'", () =>
    {
        const result = expand([["a[1.5]", "x"]]);

        expect(Array.isArray(result.a)).toBe(false);
        expect(result).toEqual({ a: { "1.5": "x" } });
    });

    test("a[-1]=x is a named key (a leading minus is not a digit): node is an object keyed '-1'", () =>
    {
        const result = expand([["a[-1]", "x"]]);

        expect(Array.isArray(result.a)).toBe(false);
        expect(result).toEqual({ a: { "-1": "x" } });
    });

    test("a[+1]=x is a named key (a leading plus is not a digit): node is an object keyed '+1'", () =>
    {
        const result = expand([["a[+1]", "x"]]);

        expect(Array.isArray(result.a)).toBe(false);
        expect(result).toEqual({ a: { "+1": "x" } });
    });

    test("a[1e2]=x is a named key (scientific notation is not a digit run): node is an object keyed '1e2'", () =>
    {
        const result = expand([["a[1e2]", "x"]]);

        expect(Array.isArray(result.a)).toBe(false);
        expect(result).toEqual({ a: { "1e2": "x" } });
    });

    test("a[0x1]=x is a named key (a hex literal is not a digit run): node is an object keyed '0x1'", () =>
    {
        const result = expand([["a[0x1]", "x"]]);

        expect(Array.isArray(result.a)).toBe(false);
        expect(result).toEqual({ a: { "0x1": "x" } });
    });

    test("a[0]=x then a[1.5]=y mixes a real index with a float: the float coerces the whole node to an object", () =>
    {
        const result = expand([
            ["a[0]", "x"],
            ["a[1.5]", "y"],
        ]);

        expect(Array.isArray(result.a)).toBe(false);
        expect(result).toEqual({ a: { "0": "x", "1.5": "y" } });
    });

    test("a[01]=x is a named key (a leading-zero form is not a canonical index): node is an object keyed '01'", () =>
    {
        const result = expand([["a[01]", "x"]]);

        expect(Array.isArray(result.a)).toBe(false);
        expect(result).toEqual({ a: { "01": "x" } });
    });

    test("a[00]=x and a[007]=x are named keys: each is an object keyed by the verbatim leading-zero string", () =>
    {
        const doubleZero = expand([["a[00]", "x"]]);

        expect(Array.isArray(doubleZero.a)).toBe(false);
        expect(doubleZero).toEqual({ a: { "00": "x" } });
        expect(expand([["a[007]", "x"]])).toEqual({ a: { "007": "x" } });
    });

    test("a[01]=x then a[1]=y stay DISTINCT object keys — a leading-zero form never collides with, nor arrays alongside, the canonical index", () =>
    {
        // Regression: `01` once passed the bare `/^\d+$/` index test and produced a surprising
        // two-element array alongside `a[1]`. A leading-zero form is now a named key, so the two
        // land as separate string keys on a plain object — no array, no collision, no Number()
        // normalisation. Array.isArray pins that the node never became an array.
        const result = expand([
            ["a[01]", "x"],
            ["a[1]", "y"],
        ]);

        expect(Array.isArray(result.a)).toBe(false);
        expect(result).toEqual({ a: { "1": "y", "01": "x" } });
    });

    test("a[0]=x then a[01]=y coerces the started array to an object: the leading-zero segment is the named key that forces coercion", () =>
    {
        const result = expand([
            ["a[0]", "x"],
            ["a[01]", "y"],
        ]);

        expect(Array.isArray(result.a)).toBe(false);
        expect(result).toEqual({ a: { "0": "x", "01": "y" } });
    });
});

describe("BracketKeyExpander — scalar ↔ container last-write-wins", () =>
{
    test("a=1 then a[b]=2: the later structural write replaces the scalar with a container", () =>
    {
        const result = expand([
            ["a", "1"],
            ["a[b]", "2"],
        ]);

        expect(result).toEqual({ a: { b: "2" } });
    });

    test("a[b]=2 then a=1: the later scalar write replaces the container", () =>
    {
        const result = expand([
            ["a[b]", "2"],
            ["a", "1"],
        ]);

        expect(result).toEqual({ a: "1" });
    });

    test("a=1 then a[]=2: the later array write replaces the scalar with a real array", () =>
    {
        const result = expand([
            ["a", "1"],
            ["a[]", "2"],
        ]);

        // The `[]` marker rebuilds the node as an array — pin that it is genuinely an Array, not
        // an object that merely `toEqual`s one.
        expect(Array.isArray(result.a)).toBe(true);
        expect(result).toEqual({ a: ["2"] });
    });

    test("a[]=2 then a=1: the later scalar write replaces the array", () =>
    {
        const result = expand([
            ["a[]", "2"],
            ["a", "1"],
        ]);

        expect(Array.isArray(result.a)).toBe(false);
        expect(result).toEqual({ a: "1" });
    });
});

describe("BracketKeyExpander — bare repeated scalar keys are last-wins, never implicitly arrayed", () =>
{
    // Arrays are opt-in via `[]` / `[n]` ONLY. A plain key repeated must NOT become an array —
    // that implicit-array behaviour is the array-type-confusion class of HTTP Parameter Pollution
    // this engine deliberately avoids.
    test("color=red then color=blue keeps the last value as a scalar — no array materialises", () =>
    {
        const result = expand([
            ["color", "red"],
            ["color", "blue"],
        ]);

        expect(Array.isArray(result.color)).toBe(false);
        expect(result).toEqual({ color: "blue" });
    });

    test("a bare key repeated three times keeps only the final value", () =>
    {
        const result = expand([
            ["color", "red"],
            ["color", "green"],
            ["color", "blue"],
        ]);

        expect(Array.isArray(result.color)).toBe(false);
        expect(result).toEqual({ color: "blue" });
    });
});

describe("BracketKeyExpander — an existing container is reused on later descent", () =>
{
    test("a[b]=1 then a[c]=2 writes both children into the SAME object node (the container wins, not last-write)", () =>
    {
        // Distinct child keys under one parent must accumulate — the second descent must reuse the
        // container built by the first, not replace it. If `descend` ever clobbered an existing
        // container, `b` would be lost and this case would fail.
        const result = expand([
            ["a[b]", "1"],
            ["a[c]", "2"],
        ]);

        expect(result).toEqual({ a: { b: "1", c: "2" } });
    });
});

describe("BracketKeyExpander — deep scalar ↔ container conflicts resolve last-write-wins at the conflicting node", () =>
{
    test("a[b]=1 then a[b][c]=2: the deeper write replaces the scalar at a.b with a container", () =>
    {
        const result = expand([
            ["a[b]", "1"],
            ["a[b][c]", "2"],
        ]);

        expect(result).toEqual({ a: { b: { c: "2" } } });
    });

    test("a[b][c]=2 then a[b]=1: the later shallower scalar write replaces the container at a.b", () =>
    {
        const result = expand([
            ["a[b][c]", "2"],
            ["a[b]", "1"],
        ]);

        expect(result).toEqual({ a: { b: "1" } });
    });
});

describe("BracketKeyExpander — adversarial three-write orderings stress last-write-wins", () =>
{
    test("a=1 then a[b]=2 then a=3: the final scalar wins, wiping the intermediate container", () =>
    {
        // scalar → container → scalar. The last write is a bare scalar, so the container built in
        // the middle is discarded entirely.
        const result = expand([
            ["a", "1"],
            ["a[b]", "2"],
            ["a", "3"],
        ]);

        expect(Array.isArray(result.a)).toBe(false);
        expect(result).toEqual({ a: "3" });
    });

    test("a[b]=1 then a=2 then a[c]=3: the middle scalar wipes b, then a[c] rebuilds a fresh container", () =>
    {
        // container(b) → scalar(wipes the container) → container(c). Because the middle scalar
        // replaced the container, `b` is gone for good; the final descent builds a brand-new
        // container holding only `c`. If `b` survived here, the middle scalar write would not have
        // taken effect — so this pins that the scalar genuinely replaced the container.
        const result = expand([
            ["a[b]", "1"],
            ["a", "2"],
            ["a[c]", "3"],
        ]);

        expect(result).toEqual({ a: { c: "3" } });
        expect(Object.keys(result.a as object)).not.toContain("b");
    });
});
