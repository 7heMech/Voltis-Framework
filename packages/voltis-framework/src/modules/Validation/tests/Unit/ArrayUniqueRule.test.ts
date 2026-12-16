import { describe, expect, test } from "bun:test";

import { v } from "#voltis/modules/Validation/Helpers/v";
import { canonicalKey } from "#voltis/modules/Validation/Internal/canonicalKey";

describe("ArrayField.unique() — deep structural equality (default)", () => {
    // Regression: the previous implementation always backed `.unique()`
    // with a raw `Set<item>`, which is reference-equality for objects.
    // `[{ id: 1 }, { id: 1 }]` would pass — two distinct object
    // references — even though the schema author almost always means
    // "no two items with the same shape". The fix promotes deep
    // structural equality to the default (via a `canonicalKey` hashing
    // helper) and keeps the legacy reference-equality semantic available
    // on `.uniqueByReference()`.

    test("two object instances with the same shape are treated as duplicates", async () => {
        // Regression: pre-fix the schema would validate successfully
        // (reference-equality `Set` saw the two objects as distinct);
        // post-fix it surfaces a unique failure under deep structural
        // equality.
        const schema = v.schema({
            tags: v.array(v.schema({ id: v.number().required() })).unique(),
        });

        const result = await schema.validateWithoutThrow({
            tags: [{ id: 1 }, { id: 1 }],
        });

        expect(result.success).toBe(false);
        if (!result.success)
        {
            expect(result.errors.first().tags).toBe("Items must be unique.");
        }
    });

    test("object key order does not affect deep-equality dedup", async () => {
        // `{ a: 1, b: 2 }` and `{ b: 2, a: 1 }` carry identical content.
        // The canonical-key helper sorts object keys so they hash the
        // same, which is what a human reader would expect "deep
        // equality" to mean.
        const schema = v.schema({
            tags: v.array(v.schema({
                a: v.number().required(),
                b: v.number().required(),
            })).unique(),
        });

        const result = await schema.validateWithoutThrow({
            tags: [{ a: 1, b: 2 }, { b: 2, a: 1 }],
        });

        expect(result.success).toBe(false);
    });

    test("arrays are order-significant — [1, 2] and [2, 1] are not duplicates", async () => {
        // Arrays are sequences, not sets. Reordering must produce a
        // different hash.
        const schema = v.schema({
            pairs: v.array(v.array(v.number().required())).unique(),
        });

        const result = await schema.validateWithoutThrow({
            pairs: [[1, 2], [2, 1]],
        });

        expect(result.success).toBe(true);
    });

    test("two Instant inputs with the same epoch are duplicates", async () => {
        // `Instant` is value-typed; two distinct constructions with the
        // same epoch milliseconds are semantically equal. Canonical-key
        // hashes by the underlying epoch reading so dedup matches that
        // semantic.
        const schema = v.schema({
            timestamps: v.array(v.instant().required()).unique(),
        });

        const result = await schema.validateWithoutThrow({
            timestamps: ["2024-05-09T12:00:00Z", "2024-05-09T12:00:00Z"],
        });

        expect(result.success).toBe(false);
    });

    test("primitives dedup correctly across mixed types — `1` and `\"1\"` are not duplicates", async () => {
        // The canonical-key helper tags every leaf with its type so
        // `1` (number) and `"1"` (string) hash to different keys.
        // Without the tag, JSON.stringify alone would collapse them.
        expect(canonicalKey(1)).not.toBe(canonicalKey("1"));
        expect(canonicalKey(null)).not.toBe(canonicalKey("null"));
        expect(canonicalKey(true)).not.toBe(canonicalKey("true"));
        expect(canonicalKey(undefined)).not.toBe(canonicalKey(null));
    });

    test("happy path: a heterogenous array of unique objects validates cleanly", async () => {
        const schema = v.schema({
            tags: v.array(v.schema({ id: v.number().required(), label: v.string().required() })).unique(),
        });

        const result = await schema.validateWithoutThrow({
            tags: [
                { id: 1, label: "alpha" },
                { id: 2, label: "beta"  },
                { id: 3, label: "gamma" },
            ],
        });

        expect(result.success).toBe(true);
    });
});

describe("ArrayField.unique(selector) — projection-based dedup", () => {
    test("dedups by the projected key, ignoring the rest of the item", async () => {
        // Two items whose `id` matches collide even though other fields
        // differ — the selector's projection is the only thing that
        // matters for uniqueness.
        const schema = v.schema({
            users: v.array(v.schema({
                id:   v.number().required(),
                name: v.string().required(),
            })).unique(function(item) { return item.id; }),
        });

        const result = await schema.validateWithoutThrow({
            users: [
                { id: 1, name: "Alice" },
                { id: 1, name: "Bob"   },  // same id, different name → duplicate
            ],
        });

        expect(result.success).toBe(false);
    });

    test("items with the same other-fields but different selector keys are not duplicates", async () => {
        // Inverse: identical shape except for the selected key are
        // considered DISTINCT, because the selector says "this is the
        // identity".
        const schema = v.schema({
            users: v.array(v.schema({
                id:   v.number().required(),
                name: v.string().required(),
            })).unique(function(item) { return item.id; }),
        });

        const result = await schema.validateWithoutThrow({
            users: [
                { id: 1, name: "Alice" },
                { id: 2, name: "Alice" },
            ],
        });

        expect(result.success).toBe(true);
    });

    test("the selector may return an object — the projection itself is deep-deduped", async () => {
        // A selector returning a compound key (e.g. composite-ID
        // dedup) is supported. The projection is hashed via the same
        // canonical-key path, so structurally-equal projections
        // collide regardless of object identity.
        const schema = v.schema({
            records: v.array(v.schema({
                tenant: v.string().required(),
                id:     v.number().required(),
                blob:   v.string().required(),
            })).unique(function(item) { return { tenant: item.tenant, id: item.id }; }),
        });

        const result = await schema.validateWithoutThrow({
            records: [
                { tenant: "acme", id: 1, blob: "x" },
                { tenant: "acme", id: 1, blob: "y" },  // same composite key
            ],
        });

        expect(result.success).toBe(false);
    });
});

describe("ArrayField.unique({ compare }) — custom pairwise comparator", () => {
    test("case-insensitive string equality via a custom comparator", async () => {
        // The use case the previous design couldn't express: two
        // strings differing only in case must collide. A selector
        // could approximate this with `item.toLowerCase()`, but the
        // `compare` form lets userland keep the original strings in
        // the output while still deduping on a derived equivalence.
        const schema = v.schema({
            tags: v.array(v.string().required()).unique({
                compare: function(left, right) { return left.toLowerCase() === right.toLowerCase(); },
            }),
        });

        const result = await schema.validateWithoutThrow({
            tags: ["Alpha", "BETA", "alpha"],
        });

        expect(result.success).toBe(false);
    });

    test("tolerance-based numeric equality via a custom comparator", async () => {
        // Floating-point fuzzy dedup — within 0.001, treat as the
        // same number. Impossible via projection because there's no
        // single canonical "rounded form" that doesn't bias the
        // boundary.
        const schema = v.schema({
            readings: v.array(v.number().required()).unique({
                compare: function(left, right) { return Math.abs(left - right) < 0.001; },
            }),
        });

        const result = await schema.validateWithoutThrow({
            readings: [1.0001, 1.0002],
        });

        expect(result.success).toBe(false);
    });

    test("a custom comparator that never finds a duplicate validates", async () => {
        const schema = v.schema({
            tags: v.array(v.string().required()).unique({
                compare: function() { return false; },
            }),
        });

        const result = await schema.validateWithoutThrow({
            tags: ["a", "a", "a", "a"],
        });

        expect(result.success).toBe(true);
    });
});

describe("ArrayField.uniqueByReference() — opt-in reference equality", () => {
    test("two distinct object instances with identical shape are treated as DIFFERENT", async () => {
        // The behaviour the old default produced — preserved here as
        // an explicit opt-in. Useful when uniqueness is defined by
        // instance identity rather than content.
        const schema = v.schema({
            tags: v.array(v.schema({ id: v.number().required() })).uniqueByReference(),
        });

        const result = await schema.validateWithoutThrow({
            tags: [{ id: 1 }, { id: 1 }],
        });

        expect(result.success).toBe(true);
    });

    test("primitive arrays behave identically to .unique() (Set semantics either way)", async () => {
        // For primitives the two methods are observationally equal —
        // `Set` already deduplicates primitives by value via
        // `SameValueZero`. Pinning this means future refactors can't
        // accidentally diverge the two paths for the primitive case.
        const schema = v.schema({
            tags: v.array(v.string().required()).uniqueByReference(),
        });

        const result = await schema.validateWithoutThrow({ tags: ["alpha", "alpha"] });

        expect(result.success).toBe(false);
    });

    test("uniqueByReference accepts a selector and dedups the projection by reference", async () => {
        // Selector form on the reference-equality path — projects each
        // item, then deduplicates the projections via `Set`'s
        // `SameValueZero` semantics. With primitive projections this
        // is observationally identical to `.unique(selector)`.
        const schema = v.schema({
            users: v.array(v.schema({
                id:   v.number().required(),
                name: v.string().required(),
            })).uniqueByReference(function(item) { return item.id; }),
        });

        const result = await schema.validateWithoutThrow({
            users: [
                { id: 1, name: "Alice" },
                { id: 1, name: "Bob"   },
            ],
        });

        expect(result.success).toBe(false);
    });
});

describe("canonicalKey internals", () => {
    // Direct unit coverage of the helper — useful to pin specific
    // edge cases that the end-to-end tests above can't easily express.

    test("NaN hashes consistently with itself even though NaN !== NaN", () => {
        // Without explicit NaN handling, two NaN items would never be
        // reported as duplicates of each other (since `NaN !== NaN`
        // in JS). The helper folds every NaN to a single key.
        expect(canonicalKey(Number.NaN)).toBe(canonicalKey(Number.NaN));
    });

    test("null, undefined, false, 0, and \"\" all hash distinctly", () => {
        // Falsy values that JS conflates under loose equality must
        // stay distinct under structural equality — they carry
        // different types and semantic meanings.
        const keys = new Set([
            canonicalKey(null),
            canonicalKey(undefined),
            canonicalKey(false),
            canonicalKey(0),
            canonicalKey(""),
        ]);

        expect(keys.size).toBe(5);
    });

    test("nested objects hash structurally regardless of key insertion order", () => {
        const left = { outer: { inner: 1, other: 2 } };
        const right = { outer: { other: 2, inner: 1 } };

        expect(canonicalKey(left)).toBe(canonicalKey(right));
    });

    test("a cyclic value throws with a clear message rather than recursing forever", () => {
        // The contract for the helper is "structural hash for
        // validated JSON-shaped data", which is acyclic. A cycle
        // indicates non-JSON input or a programmer error; failing
        // loud surfaces it.
        const root: Record<string, unknown> = { name: "root" };
        root.self = root;

        expect(() => canonicalKey(root)).toThrow(/cycle/);
    });

    test("the same value appearing in two unrelated branches of a tree is NOT mistaken for a cycle", () => {
        // The cycle-tracker uses a WeakSet that's popped on the way
        // back up — so seeing the same value twice via different
        // paths is allowed.
        const shared = { id: 1 };
        const value = { left: shared, right: shared };

        expect(() => canonicalKey(value)).not.toThrow();
    });

    test("the same function reference hashes consistently with itself", () => {
        // Identity-based dedup floor: the same function passed twice
        // must produce the same key, otherwise `UniqueItemsRule` could
        // never detect a duplicate function reference in an array.
        const callable = function() { return 1; };

        expect(canonicalKey(callable)).toBe(canonicalKey(callable));
    });

    test("two distinct anonymous functions hash to DIFFERENT keys", () => {
        // Regression: the previous implementation read
        // `Function.prototype.name`, which is the empty string for both
        // of these — collapsing them into the same key (`fn:anon`) and
        // surfacing them as false-positive duplicates. The identity
        // registry now keys by the function object itself, so distinct
        // closures hash distinctly.
        const left  = function() { return 1; };
        const right = function() { return 2; };

        expect(canonicalKey(left)).not.toBe(canonicalKey(right));
    });

    test("array of [\"a,s:b\"] does NOT collide with array of [\"a\", \"b\"] (delimiter-injection regression)", () => {
        // Regression: the previous encoding joined child keys with a
        // bare comma, so a string element whose canonical form
        // contained a comma (e.g. `"a,s:b"` → `s:a,s:b`) hashed
        // identically to two adjacent string elements (`"a"`, `"b"` →
        // `s:a`, `s:b`). Both produced `a[s:a,s:b]`, causing
        // `UniqueItemsRule` to report false-positive duplicates. The
        // length-prefix encoding makes that impossible by construction.
        expect(canonicalKey(["a,s:b"])).not.toBe(canonicalKey(["a", "b"]));
    });

    test("object { x: 'a,\"y\":s:b' } does NOT collide with object { x: 'a', y: 'b' } (delimiter-injection regression)", () => {
        // Same delimiter-injection class of bug as the array case, on
        // the object branch. The previous encoding joined entries with
        // a bare comma, so a string value whose canonical form
        // contained `,"y":s:b` could synthesise a fake second entry
        // when joined onto a key starting with `"y":...`. The example
        // here is the minimal pair that demonstrates it.
        expect(canonicalKey({ x: 'a,"y":s:b' })).not.toBe(canonicalKey({ x: 'a', y: 'b' }));
    });

    test("UniqueItemsRule correctly distinguishes [\"a,s:b\"] from [\"a\", \"b\"] under .unique()", async () => {
        // End-to-end form of the regression: two arrays whose contents
        // differ but used to hash identically must now be observed as
        // distinct items by the rule. Pre-fix `nestedArrays: [["a,s:b"], ["a", "b"]]`
        // would surface a spurious "Items must be unique." failure;
        // post-fix it validates cleanly because the two inner arrays
        // genuinely have different content.
        const schema = v.schema({
            nestedArrays: v.array(v.array(v.string().required())).unique(),
        });

        const result = await schema.validateWithoutThrow({
            nestedArrays: [["a,s:b"], ["a", "b"]],
        });

        expect(result.success).toBe(true);
    });

    test("two distinct functions sharing the same `.name` hash to DIFFERENT keys (minification safety)", () => {
        // Regression guard for the `--minify` failure mode: production
        // bundlers mangle every function `.name` down to a single
        // letter, so two unrelated functions in a minified build would
        // both report `.name === "a"`. The previous implementation
        // would then treat them as duplicates. This test simulates the
        // post-minification world by giving two distinct functions the
        // same `.name` via `Object.defineProperty` and pins that the
        // helper still hashes them distinctly via reference identity.
        const left  = function() { return 1; };
        const right = function() { return 2; };

        Object.defineProperty(left,  "name", { value: "a" });
        Object.defineProperty(right, "name", { value: "a" });

        expect(canonicalKey(left)).not.toBe(canonicalKey(right));
    });
});
