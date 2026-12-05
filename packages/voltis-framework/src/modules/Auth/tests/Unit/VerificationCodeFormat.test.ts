import { describe, expect, test } from "bun:test";
import { VerificationCodeFormat } from "@voltis/modules/Auth/Codes/VerificationCodeFormat";

/**
 * The shape of an email verification code: the alphabet it is drawn
 * from, a code as it is made and as an email shows it, and how what a
 * person typed is read back before it is checked.
 *
 * A code is short, so its strength rests on its alphabet and length
 * together with the five tries and the wait between codes. These cases
 * pin the alphabet with no look-alikes, that every character of it can
 * be drawn, and every shape of typed text the reader accepts or refuses,
 * so a guess that cannot be a code never reaches the hash check.
 */

/** The digits and capital letters a code could be written in, before the look-alikes are taken out. */
const DIGITS_AND_CAPITALS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** The characters a person could misread as one another: `0` and `O`, and `1`, `I` and `L`. */
const LOOK_ALIKE_CHARACTERS: readonly string[] = ["0", "O", "1", "I", "L"];

/** The alphabet a code must be drawn from: the digits and capitals with every look-alike removed. */
const EXPECTED_ALPHABET = [...DIGITS_AND_CAPITALS].filter((character) => LOOK_ALIKE_CHARACTERS.includes(character) === false).join("");

/** Eight characters of the expected alphabet, and nothing else. */
const CODE_SHAPE = new RegExp(`^[${EXPECTED_ALPHABET}]{8}$`);

/** A code a case types, in the form it is made. */
const MADE_CODE = "K7QM4XTP";

/** `count` new codes. */
function generateCodes(count: number): readonly string[]
{
    return Array.from({ length: count }, () => VerificationCodeFormat.generate());
}

describe("VerificationCodeFormat — the alphabet", () =>
{
    test("is the 31 digits and capital letters left once 0, O, 1, I and L are removed, so no character can be misread as another", () =>
    {
        expect(VerificationCodeFormat.ALPHABET).toBe(EXPECTED_ALPHABET);
        expect(VerificationCodeFormat.ALPHABET).toHaveLength(31);
    });

    test("a code is eight characters long", () =>
    {
        expect(VerificationCodeFormat.CODE_LENGTH).toBe(8);
    });
});

describe("VerificationCodeFormat.generate()", () =>
{
    test("makes eight characters of the alphabet with no separator, ready to be hashed and stored", () =>
    {
        for (const code of generateCodes(200))
        {
            expect(code).toMatch(CODE_SHAPE);
        }
    });

    test("can draw every character of the alphabet at every position, so no character is left out of the codes it makes", () =>
    {
        // With 2,000 fair draws per position, a character is missed at one
        // position with a chance of about 1 in 10^28.
        const codes = generateCodes(2000);

        for (let position = 0; position < VerificationCodeFormat.CODE_LENGTH; position += 1)
        {
            const charactersSeen = new Set(codes.map((code) => code.charAt(position)));

            expect([...charactersSeen].sort().join("")).toBe(EXPECTED_ALPHABET);
        }
    });

    test("makes a different code each time, so one code says nothing about the next", () =>
    {
        const codes = generateCodes(500);

        expect(new Set(codes).size).toBe(codes.length);
    });
});

describe("VerificationCodeFormat.formatForDisplay()", () =>
{
    test("shows a code as two groups of four with a hyphen between, as an email shows it", () =>
    {
        expect(VerificationCodeFormat.formatForDisplay(MADE_CODE)).toBe("K7QM-4XTP");
    });

    test("what it shows is read back as the code it was made from", () =>
    {
        for (const code of generateCodes(50))
        {
            expect(VerificationCodeFormat.readTyped(VerificationCodeFormat.formatForDisplay(code))).toBe(code);
        }
    });
});

describe("VerificationCodeFormat.readTyped() — what a person typed, read as a code", () =>
{
    test.each([
        ["as it was made", "K7QM4XTP"],
        ["as the email shows it, with its hyphen", "K7QM-4XTP"],
        ["in lower case", "k7qm-4xtp"],
        ["in mixed case", "K7qm4Xtp"],
        ["with a space in place of the hyphen", "K7QM 4XTP"],
        ["with a space between every character", "K 7 Q M 4 X T P"],
        ["with a tab in place of the hyphen", "K7QM\t4XTP"],
        ["with white space at each end, as a paste brings", " K7QM-4XTP \n"],
        ["with a non-breaking space, as copied from an HTML email", "K7QM\u00A04XTP"],
        ["with a hyphen between every pair", "K7-QM-4X-TP"],
    ])("a code typed %s is read as its eight characters in capitals", (_description, typedCode) =>
    {
        expect(VerificationCodeFormat.readTyped(typedCode)).toBe(MADE_CODE);
    });

    test.each([
        ["one character short", "K7QM4XT"],
        ["one character over", "K7QM4XTPA"],
        ["empty", ""],
        ["made of separators alone", " - \t-"],
        ["with a character no code holds", "K7QM4XT!"],
        ["with an en dash in place of the hyphen", "K7QM\u20134XTP"],
        ["with a zero-width space inside it", "K7QM\u200B4XTP"],
        ["with a NUL character after it", "K7QM4XTP\x00"],
        ["in full-width characters", "\uFF2B\uFF17\uFF31\uFF2D\uFF14\uFF38\uFF34\uFF30"],
        ["with a lone surrogate in place of a character", "K7QM4XT\uD800"],
    ])("text typed %s cannot be a code, so it is read as none", (_description, typedCode) =>
    {
        expect(VerificationCodeFormat.readTyped(typedCode)).toBeNull();
    });

    test.each([
        ["0", "K7QM4XT0"],
        ["O", "K7QM4XTO"],
        ["o, which reads as O", "K7QM4XTo"],
        ["1", "K7QM4XT1"],
        ["I", "K7QM4XTI"],
        ["i, which reads as I", "K7QM4XTi"],
        ["L", "K7QM4XTL"],
        ["l, which reads as L", "K7QM4XTl"],
    ])("a code typed with the look-alike %s cannot be one, so it is read as none and is never checked against a hash", (_lookAlike, typedCode) =>
    {
        expect(VerificationCodeFormat.readTyped(typedCode)).toBeNull();
    });

    test.each([
        ["a number", 23456789],
        ["null", null],
        ["undefined", undefined],
        ["an object", { code: MADE_CODE }],
        ["an array holding a code", [MADE_CODE]],
        ["a String object", new String(MADE_CODE)],
        ["true", true],
    ])("a value that is not text, such as %s, is read as no code", (_description, typedValue) =>
    {
        expect(VerificationCodeFormat.readTyped(typedValue)).toBeNull();
    });

    test.each([
        ["the German sharp s, whose capital is SS", "K7QM4X\u00DF"],
        ["the long s, whose capital is S", "K7QM4XT\u017F"],
        ["the st ligature, whose capital is ST", "K7QM4X\uFB06"],
    ])("a character outside the alphabet is refused even when its capital is letters of the alphabet: %s", (_description, typedCode) =>
    {
        // Each typed text holds a character no code is made of, so it is
        // not eight characters of the alphabet, and must not be read as
        // the code its capitals spell.
        expect(VerificationCodeFormat.readTyped(typedCode)).toBeNull();
    });
});
