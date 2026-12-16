import { describe, expect, test } from "bun:test";
import { BracketKeyExpander } from "#voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";
import {
    KeyExpansionError,
    MaxFieldCountExceededError,
    MaxNestingDepthExceededError,
} from "#voltis/modules/Utilities/BracketKeyExpander/Errors/KeyExpansionError";

/**
 * Build a single bracket-notation key with exactly `segmentCount` segments.
 *
 * `segmentCount` counts the way the engine counts: the bare root is segment 1, and each
 * appended `[child]` group adds one more. So `buildDeepKey(3)` yields `"root[s1][s2]"`,
 * a key the expander treats as 3 segments deep.
 */
function buildDeepKey(segmentCount: number): string
{
    let key = "root";

    for (let segment = 1; segment < segmentCount; segment += 1)
    {
        key += `[s${segment}]`;
    }

    return key;
}

/**
 * Build `entryCount` distinct top-level entries (`field0`..`fieldN-1`), each a plain scalar key
 * so no entry trips the depth guard — isolating the breadth (`maxFields`) limit under test.
 */
function buildEntries(entryCount: number): Array<[string, unknown]>
{
    const entries: Array<[string, unknown]> = [];

    for (let index = 0; index < entryCount; index += 1)
    {
        entries.push([`field${index}`, String(index)]);
    }

    return entries;
}

describe("BracketKeyExpander — denial-of-service limits", () => {
    describe("maxDepth: per-key nesting guard", () => {
        describe("defaults (no-arg expander → maxDepth 16)", () => {
            const expander = new BracketKeyExpander();

            test("a key nesting exactly 16 segments deep passes at the default ceiling", () => {
                const key = buildDeepKey(16);
                const result = expander.expand([[key, "v"]]);

                // The 16-segment key materialises into a 16-level structure rather than throwing.
                expect(result).toBeDefined();
                expect(Object.keys(result)).toEqual(["root"]);
            });

            test("a key nesting 17 segments deep throws MaxNestingDepthExceededError at the default ceiling", () => {
                const key = buildDeepKey(17);

                expect(() => expander.expand([[key, "v"]])).toThrow(MaxNestingDepthExceededError);
            });
        });

        describe("custom small limit boundary (maxDepth 2)", () => {
            const expander = new BracketKeyExpander({ maxDepth: 2 });

            test("'a[b]' (2 segments) is accepted exactly at the limit", () => {
                const result = expander.expand([["a[b]", "v"]]);

                expect(result).toEqual({ a: { b: "v" } });
            });

            test("'a[b][c]' (3 segments) throws MaxNestingDepthExceededError just past the limit", () => {
                expect(() => expander.expand([["a[b][c]", "v"]])).toThrow(MaxNestingDepthExceededError);
            });
        });

        describe("custom limit maxDepth 1 (only flat keys permitted)", () => {
            const expander = new BracketKeyExpander({ maxDepth: 1 });

            test("a plain key (1 segment) is accepted", () => {
                expect(expander.expand([["a", "v"]])).toEqual({ a: "v" });
            });

            test("'a[b]' (2 segments) throws MaxNestingDepthExceededError", () => {
                expect(() => expander.expand([["a[b]", "v"]])).toThrow(MaxNestingDepthExceededError);
            });
        });

        describe("degenerate limit maxDepth 0", () => {
            const expander = new BracketKeyExpander({ maxDepth: 0 });

            test("even a plain single-segment key throws MaxNestingDepthExceededError (segments.length 1 > 0)", () => {
                expect(() => expander.expand([["a", "v"]])).toThrow(MaxNestingDepthExceededError);
            });

            test("an empty iterable still returns an empty object — the loop never runs so the guard is never reached", () => {
                const result = expander.expand([]);

                expect(result).toEqual({});
                expect(Object.getPrototypeOf(result)).toBeNull();
            });
        });

        describe("MaxNestingDepthExceededError payload and message", () => {
            test("carries .key, .depth and .maxDepth, and the message names the key and both numbers", () => {
                const expander = new BracketKeyExpander({ maxDepth: 2 });
                let captured: MaxNestingDepthExceededError | undefined;

                try
                {
                    expander.expand([["a[b][c]", "v"]]);
                }
                catch (error)
                {
                    captured = error as MaxNestingDepthExceededError;
                }

                expect(captured).toBeInstanceOf(MaxNestingDepthExceededError);
                expect(captured?.key).toBe("a[b][c]");
                expect(captured?.depth).toBe(3);
                expect(captured?.maxDepth).toBe(2);
                expect(captured?.message).toBe(
                    'Input key "a[b][c]" nests 3 levels deep, exceeding the maximum of 2.'
                );
            });
        });

        describe("a malformed key is stored verbatim BEFORE the depth check, so it is never depth-counted", () => {
            test("a malformed many-bracket key passes under a tiny maxDepth and lands as one verbatim top-level key", () => {
                // 'a[b[c][d][e' is malformed (nested '[' inside a group, unbalanced tail), so parseKey
                // returns null and the key is assigned verbatim — the depth guard is bypassed entirely.
                const expander = new BracketKeyExpander({ maxDepth: 2 });
                const result = expander.expand([["a[b[c][d][e", "v"]]);

                expect(result).toEqual({ "a[b[c][d][e": "v" });
            });
        });
    });

    describe("maxFields: input-breadth guard", () => {
        describe("defaults (no-arg expander → maxFields 1000)", () => {
            const expander = new BracketKeyExpander();

            test("exactly 1000 entries are all consumed at the default ceiling", () => {
                const result = expander.expand(buildEntries(1000));

                expect(Object.keys(result)).toHaveLength(1000);
                expect(result.field0).toBe("0");
                expect(result.field999).toBe("999");
            });

            test("the 1001st entry throws MaxFieldCountExceededError at the default ceiling", () => {
                expect(() => expander.expand(buildEntries(1001))).toThrow(MaxFieldCountExceededError);
            });
        });

        describe("custom small limit boundary (maxFields 2)", () => {
            test("two entries are accepted exactly at the limit", () => {
                const expander = new BracketKeyExpander({ maxFields: 2 });
                const result = expander.expand([
                    ["a", "1"],
                    ["b", "2"],
                ]);

                expect(result).toEqual({ a: "1", b: "2" });
            });

            test("the third entry throws MaxFieldCountExceededError just past the limit", () => {
                const expander = new BracketKeyExpander({ maxFields: 2 });

                expect(() =>
                    expander.expand([
                        ["a", "1"],
                        ["b", "2"],
                        ["c", "3"],
                    ])
                ).toThrow(MaxFieldCountExceededError);
            });

            test("it counts ENTRIES (loop iterations), not output nodes: three entries sharing one key still throws", () => {
                // All three entries collapse to a single output key, yet the guard counts iterations,
                // so the third entry trips it — proving the limit bounds work done, not nodes produced.
                const expander = new BracketKeyExpander({ maxFields: 2 });

                expect(() =>
                    expander.expand([
                        ["a", "1"],
                        ["a", "1"],
                        ["a", "1"],
                    ])
                ).toThrow(MaxFieldCountExceededError);
            });
        });

        describe("degenerate limit maxFields 0", () => {
            const expander = new BracketKeyExpander({ maxFields: 0 });

            test("the very first entry throws MaxFieldCountExceededError (fieldCount 1 > 0)", () => {
                expect(() => expander.expand([["a", "1"]])).toThrow(MaxFieldCountExceededError);
            });

            test("an empty iterable returns an empty object — the loop never runs so the guard is never reached", () => {
                const result = expander.expand([]);

                expect(result).toEqual({});
                expect(Object.getPrototypeOf(result)).toBeNull();
            });
        });

        describe("MaxFieldCountExceededError payload and message", () => {
            test("carries .maxFields and the message names the configured number", () => {
                const expander = new BracketKeyExpander({ maxFields: 2 });
                let captured: MaxFieldCountExceededError | undefined;

                try
                {
                    expander.expand([
                        ["a", "1"],
                        ["b", "2"],
                        ["c", "3"],
                    ]);
                }
                catch (error)
                {
                    captured = error as MaxFieldCountExceededError;
                }

                expect(captured).toBeInstanceOf(MaxFieldCountExceededError);
                expect(captured?.maxFields).toBe(2);
                expect(captured?.message).toBe("Input has more than the maximum of 2 fields.");
            });
        });
    });

    describe("which guard fires (pin the path — a regression that swapped them must fail here)", () => {
        test("a single over-deep key with a generous maxFields throws the depth error, NOT the field error", () => {
            // One entry only, so maxFields (generous) cannot be the cause; the depth ceiling must be.
            const expander = new BracketKeyExpander({ maxDepth: 2, maxFields: 1000 });

            expect(() => expander.expand([["a[b][c]", "v"]])).toThrow(MaxNestingDepthExceededError);
            expect(() => expander.expand([["a[b][c]", "v"]])).not.toThrow(MaxFieldCountExceededError);
        });

        test("many shallow entries with a generous maxDepth throw the field error, NOT the depth error", () => {
            // Every key is a single flat segment, so the depth ceiling (generous) cannot be the cause;
            // the breadth ceiling must be.
            const expander = new BracketKeyExpander({ maxDepth: 16, maxFields: 2 });
            const entries = buildEntries(3);

            expect(() => expander.expand(entries)).toThrow(MaxFieldCountExceededError);
            expect(() => expander.expand(entries)).not.toThrow(MaxNestingDepthExceededError);
        });
    });
});

describe("KeyExpansionError class family contract (constructed directly — no engine driving)", () => {
    describe("hierarchy: every error is a KeyExpansionError and an Error", () => {
        test("MaxNestingDepthExceededError is instanceof KeyExpansionError and Error", () => {
            const error = new MaxNestingDepthExceededError("a[b][c]", 3, 2);

            expect(error).toBeInstanceOf(MaxNestingDepthExceededError);
            expect(error).toBeInstanceOf(KeyExpansionError);
            expect(error).toBeInstanceOf(Error);
        });

        test("MaxFieldCountExceededError is instanceof KeyExpansionError and Error", () => {
            const error = new MaxFieldCountExceededError(1000);

            expect(error).toBeInstanceOf(MaxFieldCountExceededError);
            expect(error).toBeInstanceOf(KeyExpansionError);
            expect(error).toBeInstanceOf(Error);
        });
    });

    describe("minification-safety identifiers (static displayName + instance .name)", () => {
        test("the base KeyExpansionError exposes displayName and sets .name to its own class name", () => {
            const error = new KeyExpansionError("boom");

            expect(KeyExpansionError.displayName).toBe("KeyExpansionError");
            expect(error.name).toBe("KeyExpansionError");
            expect(error.message).toBe("boom");
        });

        test("MaxNestingDepthExceededError overrides displayName and .name to its own class name", () => {
            const error = new MaxNestingDepthExceededError("a[b]", 2, 1);

            expect(MaxNestingDepthExceededError.displayName).toBe("MaxNestingDepthExceededError");
            expect(error.name).toBe("MaxNestingDepthExceededError");
        });

        test("MaxFieldCountExceededError overrides displayName and .name to its own class name", () => {
            const error = new MaxFieldCountExceededError(5);

            expect(MaxFieldCountExceededError.displayName).toBe("MaxFieldCountExceededError");
            expect(error.name).toBe("MaxFieldCountExceededError");
        });
    });

    describe("constructed-message contract", () => {
        test("MaxNestingDepthExceededError builds a message naming the key and both numbers", () => {
            const error = new MaxNestingDepthExceededError("user[a][b][c]", 4, 3);

            expect(error.message).toBe(
                'Input key "user[a][b][c]" nests 4 levels deep, exceeding the maximum of 3.'
            );
            expect(error.key).toBe("user[a][b][c]");
            expect(error.depth).toBe(4);
            expect(error.maxDepth).toBe(3);
        });

        test("MaxFieldCountExceededError builds a message naming the configured number", () => {
            const error = new MaxFieldCountExceededError(42);

            expect(error.message).toBe("Input has more than the maximum of 42 fields.");
            expect(error.maxFields).toBe(42);
        });
    });
});
