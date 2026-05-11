import { describe, expect, test } from "bun:test";

import { MatchesRule, NotRegexRule, RegexRule } from "@voltis/modules/Validation/Rules/StringRules";
import { v } from "@voltis/modules/Validation/Helpers/v";

describe("StringRules — stateful-regex defence", () => {
    // Regression: `RegExp.prototype.test` is stateful for patterns carrying
    // the `g` (global) or `y` (sticky) flag — every call advances
    // `lastIndex`, and the next call resumes from that position rather than
    // position 0. Userland is free to hand us such a pattern via
    // `v.string().regex(/foo/g)`, and the same RegexRule instance is reused
    // across every item of an ArrayField (rule entries are spread by
    // reference in FieldValidator.copyBaseStateInto). Pre-fix, that
    // alternating `lastIndex` would flip the result between pass and fail
    // on every other call — producing baffling "validates on items 0, 2,
    // 4 but not 1, 3, 5" symptoms. The fix clones the pattern in the
    // constructor (so the user's regex is never mutated) and resets
    // `lastIndex = 0` before every `test()`.

    describe("RegexRule with a /g (global) flag pattern", () => {
        test("repeated direct calls on the same rule instance return the same result for the same input", () => {
            // The minimal reproduction — call validate() three times in a
            // row with the same matching string. Without the fix, the
            // second call would return a failure message because lastIndex
            // was advanced past the end of the string.
            const rule = new RegexRule(/^foo$/g);

            expect(rule.validate("foo")).toBe(true);
            expect(rule.validate("foo")).toBe(true);
            expect(rule.validate("foo")).toBe(true);
        });

        test("the user-supplied pattern's lastIndex is not mutated by validation", () => {
            // Defensive-copy invariant: the rule clones the regex in its
            // constructor, so calling validate() must never touch the
            // user's original pattern. This matters when userland reuses
            // the same regex across multiple call sites.
            const userPattern = /^foo$/g;
            userPattern.lastIndex = 0;

            const rule = new RegexRule(userPattern);
            rule.validate("foo");
            rule.validate("foo");

            expect(userPattern.lastIndex).toBe(0);
        });

        test("an ArrayField with a /g regex item validator validates every identical item consistently", async () => {
            // The end-to-end reproduction — this is the exact path that
            // surfaces the bug in real userland code. The same RegexRule
            // instance is reused across every item; without the fix, items
            // at odd indices would fail with the regex's fallback message
            // while items at even indices passed.
            const schema = v.schema({
                tags: v.array(v.string().required().regex(/^foo$/g)),
            });

            const result = await schema.validateSafe({
                tags: ["foo", "foo", "foo", "foo", "foo"],
            });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.tags).toEqual(["foo", "foo", "foo", "foo", "foo"]);
            }
        });

        test("an ArrayField with a /g regex still surfaces real per-item failures at the correct indices", async () => {
            // The protection side: the fix must not paper over real
            // failures. Items that genuinely don't match the pattern must
            // still produce errors at their indexed paths regardless of
            // how many matching items precede or follow them.
            const schema = v.schema({
                tags: v.array(v.string().required().regex(/^foo$/g)),
            });

            const result = await schema.validateSafe({
                tags: ["foo", "bar", "foo", "baz", "foo"],
            });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.has("tags.0")).toBe(false);
                expect(result.errors.has("tags.1")).toBe(true);
                expect(result.errors.has("tags.2")).toBe(false);
                expect(result.errors.has("tags.3")).toBe(true);
                expect(result.errors.has("tags.4")).toBe(false);
            }
        });
    });

    describe("RegexRule with a /y (sticky) flag pattern", () => {
        test("repeated direct calls on the same rule instance return the same result", () => {
            // The sticky flag has the same stateful `lastIndex` behaviour
            // as global — without the fix, the second call would attempt
            // to match starting from position 3 (past the end of "foo")
            // and fail.
            const rule = new RegexRule(/foo/y);

            expect(rule.validate("foo")).toBe(true);
            expect(rule.validate("foo")).toBe(true);
            expect(rule.validate("foo")).toBe(true);
        });
    });

    describe("NotRegexRule with a /g flag pattern", () => {
        test("repeated direct calls on the same rule instance return the same result", () => {
            // Mirror of the RegexRule regression for the inverted rule.
            // The intent here is "the value must NOT match this pattern";
            // a string that doesn't match should consistently pass on
            // every call.
            const rule = new NotRegexRule(/^foo$/g);

            expect(rule.validate("bar")).toBe(true);
            expect(rule.validate("bar")).toBe(true);
            expect(rule.validate("bar")).toBe(true);
        });

        test("an ArrayField with a /g notRegex item validator rejects every matching item consistently", async () => {
            // Inverted variant of the ArrayField scenario — a notRegex
            // rule with /g must FAIL every matching item, not alternate
            // pass/fail.
            const schema = v.schema({
                tags: v.array(v.string().required().notRegex(/^reserved$/g)),
            });

            const result = await schema.validateSafe({
                tags: ["reserved", "reserved", "reserved"],
            });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.has("tags.0")).toBe(true);
                expect(result.errors.has("tags.1")).toBe(true);
                expect(result.errors.has("tags.2")).toBe(true);
            }
        });
    });

    describe("MatchesRule inherits the stateful-regex defence from RegexRule", () => {
        test("repeated direct calls on a MatchesRule with /g return the same result", () => {
            // MatchesRule extends RegexRule without overriding the
            // constructor or validate() — so the fix must propagate
            // automatically via inheritance. This test pins that
            // contract: if a future refactor accidentally re-implements
            // either method on MatchesRule without the same defence,
            // this would start alternating.
            const rule = new MatchesRule(/^foo$/g);

            expect(rule.validate("foo")).toBe(true);
            expect(rule.validate("foo")).toBe(true);
            expect(rule.validate("foo")).toBe(true);
        });

        test("a StringField .matches(/g) chain validates every array item consistently", async () => {
            // End-to-end check via the userland `.matches()` chain method,
            // which routes through MatchesRule. Same regression scenario
            // as the RegexRule ArrayField test.
            const schema = v.schema({
                codes: v.array(v.string().required().matches(/^[A-Z]{3}$/g)),
            });

            const result = await schema.validateSafe({
                codes: ["ABC", "DEF", "GHI", "JKL"],
            });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.codes).toEqual(["ABC", "DEF", "GHI", "JKL"]);
            }
        });
    });

    describe("Flag-less patterns are unaffected", () => {
        test("a RegexRule with no flags continues to validate consistently across many calls", () => {
            // Sanity check — patterns without `g` or `y` were never
            // stateful, and the fix must not introduce any behavioural
            // change for them.
            const rule = new RegexRule(/^foo$/);

            for (let i = 0; i < 5; i++)
            {
                expect(rule.validate("foo")).toBe(true);
                expect(rule.validate("bar")).toBe("Format is invalid.");
            }
        });
    });
});
