import { describe, expect, test } from "bun:test";

import { v } from "#voltis/modules/Validation/Helpers/v";
import { LengthUnit } from "#voltis/modules/Validation/LengthUnit";
import { countStringLength } from "#voltis/modules/Validation/Internal/stringLength";

/**
 * The length rules (`.min`, `.max`, `.size`) used to count
 * `value.length`, i.e. UTF-16 code units. Strings containing emoji,
 * mathematical symbols, or other astral-plane characters then
 * counted at 2 per character — surprising for any rule that should
 * reflect what a user sees.
 *
 * The fix:
 *  - Default counting unit changes from `CodeUnits` to `CodePoints`
 *    so an emoji counts as 1 (matches modern DB character semantics
 *    and Laravel's `mb_strlen` default).
 *  - Each length method (`.min`, `.max`, `.size` on `StringField`;
 *    `.min` on `PasswordField`) takes an optional second argument
 *    `{ lengthUnit: ... }` to pick a different unit per rule.
 *  - Four units supported: `CodePoints` (default), `Graphemes`
 *    (user-perceived chars via `Intl.Segmenter`), `Bytes` (UTF-8
 *    byte length — storage/transport budgets), `CodeUnits`
 *    (legacy raw `value.length`).
 *
 * This file covers:
 *  1. The pure counting helper, per unit.
 *  2. Each unit's effect on `.min`, `.max`, `.size` via the
 *     options-object API.
 *  3. Regression pins for the original bug.
 *  4. The `PasswordField` mirror of the same behaviour.
 */

describe("countStringLength — unit semantics", () => {
    describe("CodeUnits — native UTF-16 length", () => {
        test("ASCII strings: one character per code unit", () => {
            expect(countStringLength("abc",  LengthUnit.CodeUnits)).toBe(3);
            expect(countStringLength("",     LengthUnit.CodeUnits)).toBe(0);
            expect(countStringLength("hello world", LengthUnit.CodeUnits)).toBe(11);
        });

        test("emoji count as 2 (a surrogate pair)", () => {
            expect(countStringLength("🙂", LengthUnit.CodeUnits)).toBe(2);
            expect(countStringLength("🙂🙂🙂🙂", LengthUnit.CodeUnits)).toBe(8);
        });

        test("astral mathematical symbols count as 2 each", () => {
            // U+1D544 MATHEMATICAL DOUBLE-STRUCK CAPITAL M
            expect(countStringLength("𝕄", LengthUnit.CodeUnits)).toBe(2);
        });
    });

    describe("CodePoints — Unicode code point count", () => {
        test("ASCII strings: identical to CodeUnits", () => {
            expect(countStringLength("abc",  LengthUnit.CodePoints)).toBe(3);
            expect(countStringLength("",     LengthUnit.CodePoints)).toBe(0);
        });

        test("emoji count as 1 (one code point per emoji)", () => {
            expect(countStringLength("🙂",         LengthUnit.CodePoints)).toBe(1);
            expect(countStringLength("🙂🙂🙂🙂", LengthUnit.CodePoints)).toBe(4);
        });

        test("astral mathematical symbols count as 1", () => {
            expect(countStringLength("𝕄", LengthUnit.CodePoints)).toBe(1);
        });

        test("combining marks count as separate code points (one base + one combining = 2)", () => {
            // `e` + U+0301 COMBINING ACUTE ACCENT renders as a single user-perceived
            // character but is two code points. The input is built via
            // `String.fromCodePoint(...)` rather than a literal so its byte form is
            // not at the mercy of source-file Unicode normalisation.
            const decomposedAcute = "e" + String.fromCodePoint(0x0301);
            expect(countStringLength(decomposedAcute, LengthUnit.CodePoints)).toBe(2);
        });

        test("precomposed forms count as the underlying code points", () => {
            // Precomposed `é` (U+00E9) is one code point.
            expect(countStringLength("é", LengthUnit.CodePoints)).toBe(1);
        });
    });

    describe("Graphemes — user-perceived character count", () => {
        test("ASCII strings: identical to other units", () => {
            expect(countStringLength("abc",  LengthUnit.Graphemes)).toBe(3);
        });

        test("emoji count as 1", () => {
            expect(countStringLength("🙂🙂🙂🙂", LengthUnit.Graphemes)).toBe(4);
        });

        test("combining marks merge into the base character (one grapheme)", () => {
            // `e` + U+0301 renders as a single user-perceived character.
            const decomposedAcute = "e" + String.fromCodePoint(0x0301);
            expect(countStringLength(decomposedAcute, LengthUnit.Graphemes)).toBe(1);
        });

        test("precomposed and decomposed forms count identically", () => {
            // Build the decomposed form programmatically so its byte representation
            // is independent of source-file Unicode normalisation.
            const precomposed = "café";
            const decomposed  = "cafe" + String.fromCodePoint(0x0301);

            expect(countStringLength(precomposed, LengthUnit.Graphemes)).toBe(4);
            expect(countStringLength(decomposed,  LengthUnit.Graphemes)).toBe(4);
            // Confirm code-point counts DO differ for these inputs —
            // that's exactly why Graphemes is the strictest unit.
            expect(countStringLength(precomposed, LengthUnit.CodePoints)).toBe(4);
            expect(countStringLength(decomposed,  LengthUnit.CodePoints)).toBe(5);
        });

        test("ZWJ-joined family emoji count as a single grapheme", () => {
            // 👨\u200D👩\u200D👧 — man + ZWJ + woman + ZWJ + girl: a single
            // user-perceived emoji.
            const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
            expect(countStringLength(family, LengthUnit.Graphemes)).toBe(1);
            // Without grapheme awareness, this is 5 code points
            // (3 emoji + 2 zero-width joiners).
            expect(countStringLength(family, LengthUnit.CodePoints)).toBe(5);
        });
    });

    describe("Bytes — UTF-8 byte count", () => {
        test("ASCII strings: 1 byte per character", () => {
            expect(countStringLength("abc",  LengthUnit.Bytes)).toBe(3);
            expect(countStringLength("",     LengthUnit.Bytes)).toBe(0);
        });

        test("Latin-1 precomposed accents: 2 bytes per character", () => {
            // U+00E9 (é precomposed) is 2 bytes in UTF-8.
            expect(countStringLength("é", LengthUnit.Bytes)).toBe(2);
        });

        test("BMP code points above U+07FF: 3 bytes per character", () => {
            // 'あ' (U+3042 HIRAGANA LETTER A) is 3 bytes in UTF-8.
            expect(countStringLength("あ", LengthUnit.Bytes)).toBe(3);
        });

        test("astral code points (emoji, math symbols): 4 bytes per character", () => {
            // The classic reason byte budgets diverge from character
            // counts: a single emoji is FOUR bytes in UTF-8.
            expect(countStringLength("🙂",    LengthUnit.Bytes)).toBe(4);
            expect(countStringLength("🙂🙂", LengthUnit.Bytes)).toBe(8);
        });

        test("decomposed sequences: base + each combining mark counted separately", () => {
            // 'e' (1 byte) + U+0301 COMBINING ACUTE ACCENT (2 bytes in UTF-8) = 3 bytes.
            const decomposed = "e" + String.fromCodePoint(0x0301);
            expect(countStringLength(decomposed, LengthUnit.Bytes)).toBe(3);
        });

        test("mixed ASCII + emoji adds correctly", () => {
            // 'a' (1) + emoji (4) + 'b' (1) = 6 bytes.
            expect(countStringLength("a🙂b", LengthUnit.Bytes)).toBe(6);
        });
    });
});

describe("StringField — length rules honour the options-object unit", () => {
    describe("default (no options) — code points", () => {
        test("emoji-only string of length 4 passes .max(4) under the new default", async () => {
            // Pre-fix this would have failed: `'🙂🙂🙂🙂'.length === 8`
            // → exceeds .max(4). With the code-point default, the
            // string counts as 4 characters and passes.
            const schema = v.schema({ value: v.string().required().max(4) });
            const result = await schema.validateWithoutThrow({ value: "🙂🙂🙂🙂" });
            expect(result.success).toBe(true);
        });

        test(".min(1) accepts a single emoji (regression for the original bug)", async () => {
            const schema = v.schema({ value: v.string().required().min(1) });
            const result = await schema.validateWithoutThrow({ value: "🙂" });
            expect(result.success).toBe(true);
        });

        test(".size(4) accepts a 4-emoji string (regression — code-unit count would be 8)", async () => {
            const schema = v.schema({ value: v.string().required().size(4) });
            const result = await schema.validateWithoutThrow({ value: "🙂🙂🙂🙂" });
            expect(result.success).toBe(true);
        });
    });

    describe("{ lengthUnit: LengthUnit.CodeUnits } — legacy native length", () => {
        test("emoji-only string of length 4 fails .max(4, { lengthUnit: LengthUnit.CodeUnits })", async () => {
            const schema = v.schema({
                value: v.string().required().max(4, { lengthUnit: LengthUnit.CodeUnits }),
            });
            const result = await schema.validateWithoutThrow({ value: "🙂🙂🙂🙂" });
            expect(result.success).toBe(false);
        });
    });

    describe("{ lengthUnit: LengthUnit.Graphemes } — user-perceived characters", () => {
        test("decomposed 'café' passes .max(4, { lengthUnit: LengthUnit.Graphemes }) — code points would reject", async () => {
            // The pre-fix code rejected this string (5 code units); the new code-point
            // default still rejects it (5 code points). Only the grapheme unit
            // correctly accepts it as 4 user-perceived characters. Build the
            // decomposed form programmatically so its byte representation is
            // independent of source-file Unicode normalisation.
            const decomposedCafe = "cafe" + String.fromCodePoint(0x0301);

            const schema = v.schema({
                value: v.string().required().max(4, { lengthUnit: LengthUnit.Graphemes }),
            });
            const result = await schema.validateWithoutThrow({ value: decomposedCafe });
            expect(result.success).toBe(true);
        });

        test("decomposed 'café' under default (code points) is 5 — fails .max(4)", async () => {
            // Pins the default-unit behaviour so callers know when to opt into graphemes.
            const decomposedCafe = "cafe" + String.fromCodePoint(0x0301);

            const schema = v.schema({ value: v.string().required().max(4) });
            const result = await schema.validateWithoutThrow({ value: decomposedCafe });
            expect(result.success).toBe(false);
        });

        test("a ZWJ-joined family emoji passes .max(1, { lengthUnit: LengthUnit.Graphemes })", async () => {
            const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
            const schema = v.schema({
                value: v.string().required().max(1, { lengthUnit: LengthUnit.Graphemes }),
            });
            const result = await schema.validateWithoutThrow({ value: family });
            expect(result.success).toBe(true);
        });
    });

    describe("{ lengthUnit: LengthUnit.Bytes } — UTF-8 byte budget", () => {
        test("a single emoji exceeds .max(3, { lengthUnit: LengthUnit.Bytes }) — emoji = 4 bytes", async () => {
            const schema = v.schema({
                value: v.string().required().max(3, { lengthUnit: LengthUnit.Bytes }),
            });
            const result = await schema.validateWithoutThrow({ value: "🙂" });
            expect(result.success).toBe(false);
        });

        test("a single emoji fits .max(4, { lengthUnit: LengthUnit.Bytes })", async () => {
            const schema = v.schema({
                value: v.string().required().max(4, { lengthUnit: LengthUnit.Bytes }),
            });
            const result = await schema.validateWithoutThrow({ value: "🙂" });
            expect(result.success).toBe(true);
        });

        test("ASCII string fits .size(5, { lengthUnit: LengthUnit.Bytes }) when 5 chars", async () => {
            const schema = v.schema({
                value: v.string().required().size(5, { lengthUnit: LengthUnit.Bytes }),
            });
            const result = await schema.validateWithoutThrow({ value: "hello" });
            expect(result.success).toBe(true);
        });

        test("realistic HTTP-body-style budget: payload with mixed scripts respects byte cap", async () => {
            // The use case `Bytes` exists for: enforce a byte-level
            // budget like an HTTP request body limit, regardless of
            // which scripts the input contains. `'café 🙂'` is 6
            // graphemes and 6 code points (precomposed é) but 10
            // UTF-8 bytes (c, a, f, é=2, space, emoji=4).
            const value = "café 🙂";

            const tightSchema = v.schema({
                value: v.string().required().max(9, { lengthUnit: LengthUnit.Bytes }),
            });
            expect((await tightSchema.validateWithoutThrow({ value })).success).toBe(false);

            const fitsSchema = v.schema({
                value: v.string().required().max(10, { lengthUnit: LengthUnit.Bytes }),
            });
            expect((await fitsSchema.validateWithoutThrow({ value })).success).toBe(true);
        });
    });

    describe("mixing units across rules on the same field", () => {
        test("min in graphemes, max in bytes: each rule is independent", async () => {
            // The headline benefit of the options-object API:
            // each rule carries its own unit, no field-level
            // state, no ordering surprises. "At least 2 visible
            // characters" + "fits in 16 UTF-8 bytes".
            const schema = v.schema({
                value: v.string()
                    .required()
                    .min(2, { lengthUnit: LengthUnit.Graphemes })
                    .max(16, { lengthUnit: LengthUnit.Bytes }),
            });

            // 'hi' — 2 graphemes ≥ 2 ✓, 2 bytes ≤ 16 ✓
            expect((await schema.validateWithoutThrow({ value: "hi" })).success).toBe(true);

            // 'h' — 1 grapheme < 2 ✗
            expect((await schema.validateWithoutThrow({ value: "h" })).success).toBe(false);

            // '🙂🙂🙂🙂🙂' — 5 graphemes ≥ 2 ✓, but 20 bytes > 16 ✗
            expect((await schema.validateWithoutThrow({ value: "🙂🙂🙂🙂🙂" })).success).toBe(false);
        });
    });
});

describe("PasswordField — .min honours the options-object unit", () => {
    test("default (CodePoints): 8 emoji satisfies .min(8)", async () => {
        const schema = v.schema({
            password: v.password().required().min(8),
        });
        const result = await schema.validateWithoutThrow({
            password: "🙂".repeat(8),
        });
        expect(result.success).toBe(true);
    });

    test("default (CodePoints): 3 emoji fails .min(8) (3 code points < 8)", async () => {
        const schema = v.schema({
            password: v.password().required().min(8),
        });
        const result = await schema.validateWithoutThrow({
            password: "🙂".repeat(3),
        });
        expect(result.success).toBe(false);
    });

    test("regression: 4 emoji + 1 ASCII satisfies .min(8) under codeUnits but NOT under code points", async () => {
        // 4 emoji + 'x' = 4 code points + 1 = 5 code points,
        // but 8 code units + 1 = 9 code units. Under the OLD
        // default (code units) a .min(8) requirement would have
        // passed; under the NEW default (code points) it correctly
        // fails. This pins the default-length-unit breaking change:
        // the unit shifted from code units to code points, so the
        // same input no longer satisfies .min(8).
        const value = "🙂🙂🙂🙂x";

        const codePointSchema = v.schema({
            password: v.password().required().min(8),
        });
        expect((await codePointSchema.validateWithoutThrow({ password: value })).success).toBe(false);

        const codeUnitSchema = v.schema({
            password: v.password().required().min(8, { lengthUnit: LengthUnit.CodeUnits }),
        });
        expect((await codeUnitSchema.validateWithoutThrow({ password: value })).success).toBe(true);
    });

    test("{ lengthUnit: LengthUnit.Bytes }: ASCII-only minimum byte requirement", async () => {
        // 12 ASCII chars = 12 bytes. Useful for password fields
        // that need to fit in a fixed-byte storage column.
        const schema = v.schema({
            password: v.password().required().min(12, { lengthUnit: LengthUnit.Bytes }),
        });

        expect((await schema.validateWithoutThrow({ password: "passwordpass" })).success).toBe(true);
        expect((await schema.validateWithoutThrow({ password: "short" })).success).toBe(false);
    });
});
