import { describe, expect, test } from "bun:test";

import { TextWidth } from "#voltis/modules/Console/Io/TextWidth";

/**
 * Terminal-column measurement, padding, truncation and wrapping. The
 * whole point of `TextWidth` is that `.length` counts UTF-16 code
 * units, not columns — so these cases probe exactly the inputs where
 * the two measures disagree: ANSI escapes, emoji, wide CJK glyphs, and
 * combining marks. Wrapping keeps a box inside the terminal, so every
 * wrapped line must fit its width and no character may be split.
 */

// U+0301 COMBINING ACUTE ACCENT, built via fromCharCode so the test
// source stays plain ASCII rather than embedding an invisible mark.
const combiningAcute = String.fromCharCode(0x0301);

// A family emoji: three people joined by U+200D ZERO WIDTH JOINER, one
// character two columns wide, built from code points for the same reason.
const familyEmoji = String.fromCodePoint(0x1F469, 0x200D, 0x1F469, 0x200D, 0x1F467);

function containsLoneSurrogate(text: string): boolean
{
    for (let index = 0; index < text.length; index += 1)
    {
        const code = text.charCodeAt(index);

        if (code >= 0xD800 && code <= 0xDBFF)
        {
            const nextCode = index + 1 < text.length ? text.charCodeAt(index + 1) : 0;

            if (nextCode < 0xDC00 || nextCode > 0xDFFF)
            {
                return true;
            }

            index += 1;
            continue;
        }

        if (code >= 0xDC00 && code <= 0xDFFF)
        {
            return true;
        }
    }

    return false;
}

describe("TextWidth", () => {
    describe("of — terminal column measurement", () => {
        test("plain ASCII text measures one column per character", () => {
            expect(TextWidth.of("voltis")).toBe(6);
        });

        test("the empty string measures zero columns", () => {
            expect(TextWidth.of("")).toBe(0);
        });

        test("ANSI colour escapes contribute zero columns", () => {
            const styledRed = "\x1B[31mred\x1B[39m";

            expect(styledRed.length).toBeGreaterThan(3);
            expect(TextWidth.of(styledRed)).toBe(3);
        });

        test("an emoji occupies two columns even though it is two UTF-16 code units", () => {
            const smiley = "🙂";

            expect(smiley.length).toBe(2);
            expect(TextWidth.of(smiley)).toBe(2);
        });

        test("a flag emoji (regional-indicator pair) is two columns despite four code units", () => {
            const unionFlag = "🇬🇧";

            expect(unionFlag.length).toBe(4);
            expect(TextWidth.of(unionFlag)).toBe(2);
        });

        test("a ZWJ family sequence renders as a single two-column glyph", () => {
            const family = "👨\u200D👩\u200D👧";

            expect(family.length).toBe(8);
            expect(TextWidth.of(family)).toBe(2);
        });

        test("wide CJK glyphs occupy two columns each", () => {
            expect(TextWidth.of("漢")).toBe(2);
            expect(TextWidth.of("漢字")).toBe(4);
        });

        test("a combining mark adds no width to its base character", () => {
            const decomposedE = `e${combiningAcute}`;

            expect(decomposedE.length).toBe(2);
            expect(TextWidth.of(decomposedE)).toBe(1);
        });

        test("NUL and DEL control characters count zero columns", () => {
            const withNul = "a\x00b";
            const withDel = "a\x7Fb";

            // Pin the intended bytes so silent drift in the literals is caught.
            expect(withNul.charCodeAt(1)).toBe(0);
            expect(withDel.charCodeAt(1)).toBe(0x7F);
            expect(TextWidth.of(withNul)).toBe(2);
            expect(TextWidth.of(withDel)).toBe(2);
        });
    });

    describe("padEnd — width-aware right padding", () => {
        test("pads plain text with spaces up to the target column count", () => {
            expect(TextWidth.padEnd("ok", 5)).toBe("ok   ");
        });

        test("pads emoji by visual width, not code-unit length", () => {
            // "🙂" is already 2 columns, so a 4-column target adds exactly 2 spaces.
            const padded = TextWidth.padEnd("🙂", 4);

            expect(padded).toBe("🙂  ");
            expect(TextWidth.of(padded)).toBe(4);
        });

        test("pads ANSI-styled text by its visible width", () => {
            const styled = "\x1B[32mok\x1B[39m";
            const padded = TextWidth.padEnd(styled, 5);

            expect(padded).toBe(`${styled}   `);
            expect(TextWidth.of(padded)).toBe(5);
        });

        test("returns text unchanged when it already meets the target width", () => {
            expect(TextWidth.padEnd("four", 4)).toBe("four");
        });

        test("never truncates: text wider than the target comes back unchanged", () => {
            expect(TextWidth.padEnd("漢漢", 3)).toBe("漢漢");
        });
    });

    describe("truncate — width-aware truncation with an ellipsis marker", () => {
        test("returns text unchanged when it fits, including an exact-width fit", () => {
            expect(TextWidth.truncate("hello", 10)).toBe("hello");
            expect(TextWidth.truncate("hello", 5)).toBe("hello");
        });

        test("cuts overlong text and appends the ellipsis within the width budget", () => {
            const truncated = TextWidth.truncate("abcdefgh", 5);

            expect(truncated).toBe("abcd…");
            expect(TextWidth.of(truncated)).toBe(5);
        });

        test("never splits a surrogate pair: a cut landing mid-emoji drops the whole emoji", () => {
            // "ab🙂cd" is 6 columns; a 4-column budget leaves 3 for content,
            // where the 2-column emoji no longer fits after "ab".
            const truncated = TextWidth.truncate("ab🙂cd", 4);

            expect(truncated).toBe("ab…");
            expect(containsLoneSurrogate(truncated)).toBe(false);
            expect(truncated.isWellFormed()).toBe(true);
        });

        test("a wide glyph that only half-fits the budget is dropped entirely, never squeezed", () => {
            const truncated = TextWidth.truncate("🙂🙂🙂", 4);

            expect(truncated).toBe("🙂…");
            expect(TextWidth.of(truncated)).toBe(3);
            expect(containsLoneSurrogate(truncated)).toBe(false);
        });

        test("a zero-width combining mark rides along with its base character through truncation", () => {
            const decomposed = `e${combiningAcute}abc`;
            const truncated = TextWidth.truncate(decomposed, 2);

            expect(truncated).toBe(`e${combiningAcute}…`);
            expect(TextWidth.of(truncated)).toBe(2);
        });

        test("very long input truncates down to the requested width", () => {
            const longText = "a".repeat(10_000);
            const truncated = TextWidth.truncate(longText, 10);

            expect(truncated).toBe(`${"a".repeat(9)}…`);
            expect(TextWidth.of(truncated)).toBe(10);
        });

        test("the ellipsis marker is the output floor for degenerate width budgets", () => {
            // A 1-column budget leaves no room for content — just the marker.
            expect(TextWidth.truncate("abcdef", 1)).toBe("…");

            // A 0-column budget still yields the bare marker: the marker is
            // never dropped, so the result width (1) is the achievable floor.
            expect(TextWidth.truncate("abcdef", 0)).toBe("…");
        });
    });

    describe("wrap — lines no wider than a limit", () => {
        test("text that fits is its own one line, unchanged", () => {
            expect(TextWidth.wrap("fits exactly", 12)).toEqual(["fits exactly"]);
        });

        test("the empty string is one empty line, so a box's spacer row survives", () => {
            expect(TextWidth.wrap("", 5)).toEqual([""]);
        });

        test("breaks at spaces, dropping the spaces at each break, and keeps every line within the limit", () => {
            const wrapped = TextWidth.wrap("one two three four five six seven", 13);

            expect(wrapped).toEqual(["one two three", "four five six", "seven"]);

            for (const wrappedLine of wrapped)
            {
                expect(TextWidth.of(wrappedLine)).toBeLessThanOrEqual(13);
            }
        });

        test("a run of spaces inside a line is kept, and one at a break is dropped", () => {
            expect(TextWidth.wrap("ab  cd   efgh", 6)).toEqual(["ab  cd", "efgh"]);
            expect(TextWidth.wrap("ab  cdefgh", 6)).toEqual(["ab", "cdefgh"]);
        });

        test("text of only spaces, wider than the limit, is one empty line", () => {
            expect(TextWidth.wrap("        ", 3)).toEqual([""]);
        });

        test("a word wider than the limit is broken between characters, and the pieces join back to the word", () => {
            const address = "postgres://voltis@localhost:5432/voltis_dev";
            const wrapped = TextWidth.wrap(`to ${address} now`, 16);

            expect(wrapped).toEqual(["to", "postgres://volti", "s@localhost:5432", "/voltis_dev now"]);
            expect(wrapped.slice(1, 3).join("") + "/voltis_dev").toBe(address);
        });

        test("a wide CJK glyph counts as two columns, and is never split", () => {
            expect(TextWidth.wrap("漢字漢字漢", 5)).toEqual(["漢字", "漢字", "漢"]);
        });

        test("a character wider than the limit has a line to itself rather than being split or lost", () => {
            expect(TextWidth.wrap("漢字", 1)).toEqual(["漢", "字"]);
        });

        test("an emoji sequence wider than the limit has a line to itself, its joined parts never parted", () => {
            expect(TextWidth.wrap(familyEmoji.repeat(2), 1)).toEqual([familyEmoji, familyEmoji]);
        });

        test("an emoji sequence joined by zero-width joiners stays whole, and no piece holds a lone surrogate", () => {
            const wrapped = TextWidth.wrap(familyEmoji.repeat(3), 3);

            expect(wrapped).toEqual([familyEmoji, familyEmoji, familyEmoji]);

            for (const wrappedLine of wrapped)
            {
                expect(containsLoneSurrogate(wrappedLine)).toBe(false);
            }
        });

        test("a letter stays with its combining accent: no piece starts with the accent alone", () => {
            const accented = `e${combiningAcute}`;
            const wrapped = TextWidth.wrap(accented.repeat(7), 3);

            expect(wrapped).toEqual([accented.repeat(3), accented.repeat(3), accented]);

            for (const wrappedLine of wrapped)
            {
                expect(wrappedLine.startsWith(combiningAcute)).toBe(false);
            }
        });

        test("emoji two columns wide are measured as two when breaking a word", () => {
            expect(TextWidth.wrap("🙂🙂🙂🙂🙂", 4)).toEqual(["🙂🙂", "🙂🙂", "🙂"]);
        });
    });
});
