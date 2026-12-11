import { describe, expect, test } from "bun:test";
import { BracketKeyExpander } from "#voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";

/**
 * Core engine tests for {@link BracketKeyExpander}: key parsing, malformed-key handling, basic
 * object nesting, empty input, and plain string-leaf passthrough.
 *
 * The companion suites own the slices excluded here: array building (`[]` / `[n]`), type
 * conflicts and last-write-wins coercion, the `maxDepth` / `maxFields` denial-of-service limits,
 * and the prototype-pollution / null-prototype / opaque-leaf security contract.
 *
 * `toEqual` is used throughout — it compares structure and values while ignoring the
 * null-prototype of every container, so these behavioural assertions stay readable. Explicit
 * prototype checks belong to the Security suite.
 */

const expander = new BracketKeyExpander();

function expand(entries: ReadonlyArray<readonly [string, unknown]>): Record<string, unknown>
{
    return expander.expand(entries);
}

describe("BracketKeyExpander — core key parsing and object nesting", () => {
    describe("empty input", () => {
        test("an empty iterable expands to an empty object — nothing is invented from no entries", () => {
            expect(expand([])).toEqual({});
        });
    });

    describe("plain keys without bracket notation", () => {
        test("a single plain key maps to its value unchanged — no notation means no nesting", () => {
            expect(expand([["a", "1"]])).toEqual({ a: "1" });
        });

        test("multiple distinct plain keys each become their own top-level key", () => {
            expect(expand([
                ["name", "Ada"],
                ["role", "engineer"],
                ["team", "platform"],
            ])).toEqual({ name: "Ada", role: "engineer", team: "platform" });
        });

        test("a bare digit key stays a STRING key — arrays are opt-in via brackets, never from a numeric-looking plain key", () => {
            const result = expand([["0", "zero"]]);

            expect(Array.isArray(result)).toBe(false);
            expect(result).toEqual({ "0": "zero" });
        });

        test("a key containing dots is a literal key — dot-notation is NOT a special nesting syntax", () => {
            // Only square brackets drive nesting; "a.b" is one flat key, not a path into { a: { b } }.
            expect(expand([["a.b", "v"]])).toEqual({ "a.b": "v" });
        });
    });

    describe("basic object nesting via bracket notation", () => {
        test("a single bracket group nests one level — user[name] becomes { user: { name } }", () => {
            expect(expand([["user[name]", "Ada"]])).toEqual({ user: { name: "Ada" } });
        });

        test("two bracket keys sharing a root merge into one parent object", () => {
            expect(expand([
                ["user[name]", "Ada"],
                ["user[age]", "30"],
            ])).toEqual({ user: { name: "Ada", age: "30" } });
        });

        test("three bracket groups nest three levels deep — a[b][c] becomes { a: { b: { c } } }", () => {
            expect(expand([["a[b][c]", "v"]])).toEqual({ a: { b: { c: "v" } } });
        });
    });

    describe("malformed keys are stored verbatim as a single top-level key (never reinterpreted)", () => {
        // The parser returns null for any key that is not `root` followed by a contiguous run of
        // balanced `[...]` groups. The value must survive — it is preserved under the exact
        // original key string rather than being silently mis-parsed into the wrong shape.

        test("an unbalanced open bracket 'a[' is kept verbatim, not split into a nested container", () => {
            const result = expand([["a[", "v"]]);

            expect(result).toEqual({ "a[": "v" });
            expect(result.a).toBeUndefined();
        });

        test("a bracket group missing its close 'a[b' is kept verbatim", () => {
            const result = expand([["a[b", "v"]]);

            expect(result).toEqual({ "a[b": "v" });
            expect(result.a).toBeUndefined();
        });

        test("a nested bracket inside a group 'a[b[c]]' is malformed — kept verbatim, not double-nested", () => {
            const result = expand([["a[b[c]]", "v"]]);

            expect(result).toEqual({ "a[b[c]]": "v" });
            expect(result.a).toBeUndefined();
        });

        test("trailing junk after a closed group 'a[b]c' is malformed — kept verbatim", () => {
            const result = expand([["a[b]c", "v"]]);

            expect(result).toEqual({ "a[b]c": "v" });
            expect(result.a).toBeUndefined();
        });

        test("a character between an empty group and the next bracket 'a[]b' is malformed — kept verbatim", () => {
            const result = expand([["a[]b", "v"]]);

            expect(result).toEqual({ "a[]b": "v" });
            expect(result.a).toBeUndefined();
        });

        test("a close bracket with no open 'a]b' has no '[' so it is an ordinary literal key, NOT the malformed path", () => {
            // parseKey short-circuits on the absence of '[': the whole string is the one segment.
            expect(expand([["a]b", "v"]])).toEqual({ "a]b": "v" });
        });
    });

    describe("empty-string root keys", () => {
        test("a fully empty key '' becomes the empty-string top-level key", () => {
            expect(expand([["", "v"]])).toEqual({ "": "v" });
        });

        test("a leading bracket with a named segment '[x]' nests under the empty-string root as an object", () => {
            // root segment is the slice before the first '[', which is "" here.
            expect(expand([["[x]", "v"]])).toEqual({ "": { x: "v" } });
        });

        test("a leading bracket chain '[foo][bar]' nests two levels under the empty-string root", () => {
            expect(expand([["[foo][bar]", "v"]])).toEqual({ "": { foo: { bar: "v" } } });
        });
    });

    describe("leaf value passthrough", () => {
        test("a string leaf is returned as the byte-identical same string — leaves are opaque, never transformed", () => {
            const leaf = "Ada Lovelace";
            const result = expand([["user[name]", leaf]]);

            expect((result.user as Record<string, unknown>).name).toBe(leaf);
        });

        test("an empty-string leaf survives as an empty string, not dropped or coerced to undefined", () => {
            const result = expand([["user[note]", ""]]);

            expect((result.user as Record<string, unknown>).note).toBe("");
        });
    });

    describe("adversarial keys — the parser must hold its grammar against awkward but valid input", () => {
        test("spaces inside a key are ordinary characters — 'a b[c]' nests under the literal 'a b' root", () => {
            // Whitespace is not a delimiter; only brackets are. The root segment keeps its space.
            expect(expand([["a b[c]", "v"]])).toEqual({ "a b": { c: "v" } });
        });

        test("a non-ASCII unicode root segment is preserved exactly — 'café[x]' nests under 'café'", () => {
            const result = expand([["café[x]", "v"]]);

            expect(result).toEqual({ "café": { x: "v" } });
            expect(Object.keys(result)).toEqual(["café"]);
        });

        test("a key carrying an astral emoji in a segment keeps its full UTF-16 code-unit length intact", () => {
            // "🙂".length === 2 (surrogate pair); the segment must not be truncated mid-pair.
            const result = expand([["emoji[🙂]", "v"]]);
            const inner = result.emoji as Record<string, unknown>;
            const segmentKey = Object.keys(inner)[0];

            expect(segmentKey).toBe("🙂");
            expect(segmentKey.length).toBe(2);
            expect(inner["🙂"]).toBe("v");
        });

        test("a leading/trailing whitespace segment is preserved verbatim — ' a [ b ]' is not trimmed", () => {
            // Trimming would silently change the user's key; the engine performs no normalisation.
            const result = expand([[" a [ b ]", "v"]]);

            expect(result).toEqual({ " a ": { " b ": "v" } });
        });

        test("a deeply-nested-but-valid object key within maxDepth expands to the full chain (16 segments)", () => {
            // root + 15 bracket groups = 16 segments, exactly the default maxDepth ceiling.
            const root = "a";
            const groups = Array.from({ length: 15 }, (_, index) => `[s${index}]`).join("");
            const result = expand([[`${root}${groups}`, "leaf"]]);

            // Walk the produced chain and confirm every segment materialised in order.
            let cursor: Record<string, unknown> = result;
            cursor = cursor.a as Record<string, unknown>;

            for (let index = 0; index < 15; index += 1)
            {
                const key = `s${index}`;
                const isLast = index === 14;

                if (isLast)
                {
                    expect(cursor[key]).toBe("leaf");
                }
                else
                {
                    cursor = cursor[key] as Record<string, unknown>;
                }
            }
        });
    });
});
