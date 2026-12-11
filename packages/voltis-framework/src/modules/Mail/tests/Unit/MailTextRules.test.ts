import { describe, expect, test } from "bun:test";

import { MailTextRules } from "#voltis/modules/Mail/Composition/MailTextRules";

/**
 * What the Mail module does to text before it becomes part of an email.
 * A line break in a header is how a value adds a header of its own, so
 * these rules are what stops a subject or a name from adding a recipient:
 * every control character and every kind of line break is found, and in
 * a header people read each run of them becomes one space.
 */

/** Every character of Unicode's `Cc` category: the C0 controls, DEL, and the C1 controls. */
const CONTROL_CODE_POINTS: readonly number[] = [
    ...Array.from({ length: 0x20 }, (_, offset) => offset),
    0x7F,
    ...Array.from({ length: 0x20 }, (_, offset) => 0x80 + offset),
];

const LINE_SEPARATOR: string = String.fromCodePoint(0x2028);

const PARAGRAPH_SEPARATOR: string = String.fromCodePoint(0x2029);

const NUL: string = String.fromCodePoint(0x00);

const ZERO_WIDTH_SPACE: string = String.fromCodePoint(0x200B);

const RIGHT_TO_LEFT_OVERRIDE: string = String.fromCodePoint(0x202E);

const NO_BREAK_SPACE: string = String.fromCodePoint(0xA0);

const LONE_HIGH_SURROGATE: string = String.fromCharCode(0xD83D);

const LONE_LOW_SURROGATE: string = String.fromCharCode(0xDE42);

/** `codePoint` written as U+XXXX, for a failure message. */
function nameOf(codePoint: number): string
{
    return `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;
}

describe("MailTextRules.normaliseHeaderText — text made safe for a header people read", () =>
{
    test("every control character between two words becomes one space, so none of the 65 reaches a header", () =>
    {
        const stillHoldingAControl = CONTROL_CODE_POINTS
            .filter((codePoint) => MailTextRules.normaliseHeaderText(`left${String.fromCodePoint(codePoint)}right`) !== "left right")
            .map(nameOf);

        expect(CONTROL_CODE_POINTS).toHaveLength(65);
        expect(stillHoldingAControl).toEqual([]);
    });

    test("the line separator and the paragraph separator, which are not controls, are replaced too", () =>
    {
        expect(MailTextRules.normaliseHeaderText(`left${LINE_SEPARATOR}right`)).toBe("left right");
        expect(MailTextRules.normaliseHeaderText(`left${PARAGRAPH_SEPARATOR}right`)).toBe("left right");
    });

    test("a subject that tries to add a recipient with a line break is kept as words on one line", () =>
    {
        const normalised = MailTextRules.normaliseHeaderText("Hello\r\nBcc: attacker@evil.test");

        expect(normalised).toBe("Hello Bcc: attacker@evil.test");
        expect(MailTextRules.holdsControlOrLineBreak(normalised)).toBe(false);
    });

    test("a run of controls and line breaks of every kind becomes one space, not one for each", () =>
    {
        const run = `\r\n\t${NUL}${LINE_SEPARATOR}${PARAGRAPH_SEPARATOR}${String.fromCodePoint(0x85)}`;

        expect(MailTextRules.normaliseHeaderText(`left${run}right`)).toBe("left right");
    });

    test("controls at the ends are removed with the white space around them, and text that is only controls becomes empty", () =>
    {
        expect(MailTextRules.normaliseHeaderText(`\r\n  Hello  ${NUL}\n`)).toBe("Hello");
        expect(MailTextRules.normaliseHeaderText(`\r\n${NUL}\t${LINE_SEPARATOR}`)).toBe("");
        expect(MailTextRules.normaliseHeaderText("")).toBe("");
    });

    test("ordinary spaces inside the text are left as they were written", () =>
    {
        expect(MailTextRules.normaliseHeaderText("two  spaces   kept")).toBe("two  spaces   kept");
    });

    test("emoji, accented letters and right-to-left text pass through whole", () =>
    {
        const greeting = "Grüße \u{1F642} שלום";

        expect(MailTextRules.normaliseHeaderText(greeting)).toBe(greeting);
    });

    test("a format character that is not a direction control is kept: a zero-width space, and a no-break space inside the text", () =>
    {
        const withFormatCharacters = `left${ZERO_WIDTH_SPACE}right${NO_BREAK_SPACE}end`;

        expect(MailTextRules.normaliseHeaderText(withFormatCharacters)).toBe(withFormatCharacters);
    });

    // Regression: direction controls passed through, so a sender's name
    // holding a right-to-left override showed in a mail client as text it
    // was not given.
    test.each([
        ["the right-to-left override", "\u202E"],
        ["the left-to-right override", "\u202D"],
        ["the right-to-left embedding", "\u202B"],
        ["the left-to-right embedding", "\u202A"],
        ["the pop directional formatting", "\u202C"],
        ["the right-to-left isolate", "\u2067"],
        ["the left-to-right isolate", "\u2066"],
        ["the first strong isolate", "\u2068"],
        ["the pop directional isolate", "\u2069"],
        ["the right-to-left mark", "\u200F"],
        ["the left-to-right mark", "\u200E"],
        ["the Arabic letter mark", "\u061C"],
    ])("%s is removed, leaving no space where it was", (_label, directionControl) =>
    {
        expect(MailTextRules.normaliseHeaderText(`Ada${directionControl}Lovelace`)).toBe("AdaLovelace");
    });

    test("text that holds only direction controls and white space comes back empty, for the caller to judge as an empty value", () =>
    {
        expect(MailTextRules.normaliseHeaderText(`${RIGHT_TO_LEFT_OVERRIDE} \u2066 \u200F`)).toBe("");
    });

    test("text in a right-to-left script, and an emoji joined by a zero-width joiner, are kept whole", () =>
    {
        const hebrew = "\u05E9\u05DC\u05D5\u05DD";
        const arabic = "\u0645\u0631\u062D\u0628\u0627";
        const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";

        expect(MailTextRules.normaliseHeaderText(`${hebrew} ${arabic} ${family}`)).toBe(`${hebrew} ${arabic} ${family}`);
    });

    test("a very long text with a control in every tenth place is normalised whole", () =>
    {
        const longText = Array.from({ length: 20_000 }, () => "nine char").join("\n");
        const normalised = MailTextRules.normaliseHeaderText(longText);

        expect(normalised).toHaveLength(longText.length);
        expect(normalised.includes("\n")).toBe(false);
        expect(normalised.startsWith("nine char nine char")).toBe(true);
    });

    test("the same text gives the same answer on every call, so the pattern keeps no position between calls", () =>
    {
        const answers = [1, 2, 3].map(() => MailTextRules.normaliseHeaderText("a\nb\nc"));

        expect(answers).toEqual(["a b c", "a b c", "a b c"]);
    });
});

describe("MailTextRules.holdsControlOrLineBreak — what a value written as it is must not hold", () =>
{
    test("every control character is found, wherever it sits in the text", () =>
    {
        const missed = CONTROL_CODE_POINTS
            .filter((codePoint) =>
            {
                const control = String.fromCodePoint(codePoint);

                return MailTextRules.holdsControlOrLineBreak(`${control}start`) === false
                    || MailTextRules.holdsControlOrLineBreak(`mid${control}dle`) === false
                    || MailTextRules.holdsControlOrLineBreak(`end${control}`) === false;
            })
            .map(nameOf);

        expect(missed).toEqual([]);
    });

    test("the line separator and the paragraph separator are found", () =>
    {
        expect(MailTextRules.holdsControlOrLineBreak(`a${LINE_SEPARATOR}b`)).toBe(true);
        expect(MailTextRules.holdsControlOrLineBreak(`a${PARAGRAPH_SEPARATOR}b`)).toBe(true);
    });

    test("plain text, an empty text, emoji and format characters hold none", () =>
    {
        expect(MailTextRules.holdsControlOrLineBreak("List-Unsubscribe value <https://example.test/u>")).toBe(false);
        expect(MailTextRules.holdsControlOrLineBreak("")).toBe(false);
        expect(MailTextRules.holdsControlOrLineBreak("\u{1F642} Grüße")).toBe(false);
        expect(MailTextRules.holdsControlOrLineBreak(`a${ZERO_WIDTH_SPACE}${RIGHT_TO_LEFT_OVERRIDE}${NO_BREAK_SPACE}b`)).toBe(false);
    });

    test("asking twice about the same text gives the same answer, so a later check is never skipped by an earlier one", () =>
    {
        const answers = [1, 2, 3, 4].map(() => MailTextRules.holdsControlOrLineBreak("a\nb"));

        expect(answers).toEqual([true, true, true, true]);
    });
});

describe("MailTextRules.isWellFormed — text that can be written as UTF-8 unchanged", () =>
{
    test("a lone high surrogate, a lone low surrogate, and a pair in the wrong order are not well formed", () =>
    {
        expect(MailTextRules.isWellFormed(`a${LONE_HIGH_SURROGATE}b`)).toBe(false);
        expect(MailTextRules.isWellFormed(`a${LONE_LOW_SURROGATE}b`)).toBe(false);
        expect(MailTextRules.isWellFormed(`${LONE_LOW_SURROGATE}${LONE_HIGH_SURROGATE}`)).toBe(false);
        expect(MailTextRules.isWellFormed(LONE_HIGH_SURROGATE)).toBe(false);
    });

    test("a surrogate pair in order is one character, an emoji, and is well formed", () =>
    {
        const emoji = `${LONE_HIGH_SURROGATE}${LONE_LOW_SURROGATE}`;

        expect(emoji).toBe("\u{1F642}");
        expect(MailTextRules.isWellFormed(emoji)).toBe(true);
    });

    test("empty text, plain text and text holding controls are well formed: a control is a matter for the other checks", () =>
    {
        expect(MailTextRules.isWellFormed("")).toBe(true);
        expect(MailTextRules.isWellFormed("plain")).toBe(true);
        expect(MailTextRules.isWellFormed(`a${NUL}\r\nb`)).toBe(true);
    });

    test("normaliseHeaderText() does not repair a lone surrogate, so a caller checks isWellFormed() first", () =>
    {
        const broken = `name${LONE_HIGH_SURROGATE}`;

        expect(MailTextRules.isWellFormed(MailTextRules.normaliseHeaderText(broken))).toBe(false);
    });
});

describe("MailTextRules.excerptForMessage — text made fit to repeat in a message", () =>
{
    test("text shorter than the limit is carried whole, on one line", () =>
    {
        expect(MailTextRules.excerptForMessage("first\r\nsecond", 80)).toBe("first second");
    });

    test("text longer than the limit is cut to it, counted after the line breaks became spaces", () =>
    {
        expect(MailTextRules.excerptForMessage(`ab\r\n\r\n${"c".repeat(10)}`, 5)).toBe("ab cc");
    });

    test("a cut that would land between the two code units of an emoji is made before the emoji", () =>
    {
        const excerpt = MailTextRules.excerptForMessage(`abc\u{1F642}def`, 4);

        expect(excerpt).toBe("abc");
        expect(excerpt.isWellFormed()).toBe(true);
    });

    test("a cut that lands just after a whole emoji keeps it", () =>
    {
        expect(MailTextRules.excerptForMessage(`abc\u{1F642}def`, 5)).toBe(`abc\u{1F642}`);
    });

    test("a lone surrogate the text already held is not this method's to remove: only its own cut is kept whole", () =>
    {
        expect(MailTextRules.excerptForMessage(`a${LONE_LOW_SURROGATE}b`, 80)).toBe(`a${LONE_LOW_SURROGATE}b`);
    });

    test("empty text, and a limit of nothing, give empty text", () =>
    {
        expect(MailTextRules.excerptForMessage("", 80)).toBe("");
        expect(MailTextRules.excerptForMessage("abc", 0)).toBe("");
    });
});

describe("MailTextRules.removeDirectionControls — text that reads only as it was given", () =>
{
    test("a right-to-left override that hides an .exe behind .pdf is removed, so the name reads as it is", () =>
    {
        expect(MailTextRules.removeDirectionControls(`invoice${RIGHT_TO_LEFT_OVERRIDE}fdp.exe`)).toBe("invoicefdp.exe");
    });

    test("only direction controls are removed: line breaks, controls and white space are left for the other rules", () =>
    {
        expect(MailTextRules.removeDirectionControls(`a${RIGHT_TO_LEFT_OVERRIDE}\r\n${NUL} b`)).toBe(`a\r\n${NUL} b`);
    });
});
