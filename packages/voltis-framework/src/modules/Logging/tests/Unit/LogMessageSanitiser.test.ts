import { describe, expect, test } from "bun:test";

import { LogMessageSanitiser } from "#voltis/modules/Logging/LogMessageSanitiser";

/**
 * The set of characters every log formatter escapes, and the two forms it
 * escapes them in. A logged string that carries a line break, a terminal
 * control or a bidi control could otherwise forge a log entry, rewrite a
 * tailing terminal or reorder how a line is displayed, so this file pins
 * which characters `sanitise()` and `sanitiseJson()` escape, which they
 * deliberately leave alone (tab, bidi marks, joiners, printable Unicode),
 * and that `sanitiseJson()` output always parses back to the value that was
 * serialised.
 */

// Real control characters are constructed at runtime rather than embedded in
// source. This keeps the source bytes plain ASCII so editors, diff tools, and
// version control treat the file as text — embedding raw NUL/ESC/DEL bytes in
// string literals causes Git and GitHub to classify the file as binary.
const NUL = String.fromCharCode(0x00);
const VERTICAL_TAB = String.fromCharCode(0x0B);
const FORM_FEED = String.fromCharCode(0x0C);
const ESCAPE = String.fromCharCode(0x1B);
const DEL = String.fromCharCode(0x7F);
const C1_CSI = String.fromCharCode(0x9B);
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);
const RIGHT_TO_LEFT_OVERRIDE = String.fromCharCode(0x202E);
const LEFT_TO_RIGHT_MARK = String.fromCharCode(0x200E);
const RIGHT_TO_LEFT_MARK = String.fromCharCode(0x200F);
const ARABIC_LETTER_MARK = String.fromCharCode(0x061C);
const ZERO_WIDTH_JOINER = String.fromCharCode(0x200D);
const ZERO_WIDTH_NON_JOINER = String.fromCharCode(0x200C);

/** The bidi embedding, override and isolate controls: the Trojan Source set. */
const BIDI_CONTROLS: ReadonlyArray<readonly [string, number]> = [
    ["LRE (U+202A)", 0x202A],
    ["RLE (U+202B)", 0x202B],
    ["PDF (U+202C)", 0x202C],
    ["LRO (U+202D)", 0x202D],
    ["RLO (U+202E)", 0x202E],
    ["LRI (U+2066)", 0x2066],
    ["RLI (U+2067)", 0x2067],
    ["FSI (U+2068)", 0x2068],
    ["PDI (U+2069)", 0x2069],
];

/** Every unsafe character `JSON.stringify` writes raw, by code point. */
const UNSAFE_CODE_POINTS_LEFT_BY_JSON: readonly number[] = [
    0x7F,
    0x80,
    0x9B,
    0x9F,
    0x2028,
    0x2029,
    ...BIDI_CONTROLS.map(([, codePoint]) => codePoint),
];

const ANY_UNSAFE_CHARACTER = /[\x00-\x08\x0A-\x1F\x7F-\x9F\u{2028}\u{2029}\u{202A}-\u{202E}\u{2066}-\u{2069}]/u;

function unicodeEscapeOf(codePoint: number): string
{
    return `\\u${codePoint.toString(16).padStart(4, "0")}`;
}

describe("LogMessageSanitiser", () => {
    describe("safe input", () => {
        test("returns plain ASCII messages unchanged", () => {
            const message = "User 42 signed in from 192.168.1.10";

            expect(LogMessageSanitiser.sanitise(message)).toBe(message);
        });

        test("returns the empty string unchanged", () => {
            expect(LogMessageSanitiser.sanitise("")).toBe("");
        });

        test("preserves printable Unicode (accents, CJK, emoji, Arabic and Hebrew letters)", () => {
            // Non-control characters must pass through verbatim — sanitisation
            // is only concerned with characters that break log line framing,
            // manipulate terminals or reorder the displayed line.
            const message = "café 日本語 🚀 مرحبا שלום";

            expect(LogMessageSanitiser.sanitise(message)).toBe(message);
        });

        test("preserves tab characters because they do not break log parsers", () => {
            const message = "key\tvalue\tnext";

            expect(LogMessageSanitiser.sanitise(message)).toBe(message);
        });

        test("preserves the bidi marks LRM, RLM and ALM, which right-to-left text uses", () => {
            const message = `price ${LEFT_TO_RIGHT_MARK}42${RIGHT_TO_LEFT_MARK} total${ARABIC_LETTER_MARK}`;

            expect(LogMessageSanitiser.sanitise(message)).toBe(message);
        });

        test("preserves the joiners: a ZWJ emoji sequence and a Persian word written with ZWNJ", () => {
            const familyEmoji = ["👨", "👩", "👧"].join(ZERO_WIDTH_JOINER);
            const persianWord = `می${ZERO_WIDTH_NON_JOINER}خواهم`;
            const message = `${familyEmoji} ${persianWord}`;

            expect(LogMessageSanitiser.sanitise(message)).toBe(message);
        });
    });

    describe("CRLF / newline injection", () => {
        test("escapes a single line feed as the literal characters \\n", () => {
            // The forged second line below would otherwise appear as its own
            // log entry once written to a file or terminal.
            const message = "login failed\n2026-05-08 10:00:00 [Voltis] [Auth] INFO   admin promoted user 1";

            const sanitised = LogMessageSanitiser.sanitise(message);

            expect(sanitised).toBe("login failed\\n2026-05-08 10:00:00 [Voltis] [Auth] INFO   admin promoted user 1");
            expect(sanitised).not.toContain("\n");
        });

        test("escapes a carriage return as the literal characters \\r", () => {
            const message = "first\rsecond";

            expect(LogMessageSanitiser.sanitise(message)).toBe("first\\rsecond");
        });

        test("escapes a CRLF pair as \\r\\n", () => {
            const message = "first\r\nsecond";

            expect(LogMessageSanitiser.sanitise(message)).toBe("first\\r\\nsecond");
        });

        test("escapes every newline when several appear in one message", () => {
            const message = "a\nb\nc";

            expect(LogMessageSanitiser.sanitise(message)).toBe("a\\nb\\nc");
        });

        test("escapes the line and paragraph separators, which some editors and log viewers break lines on", () => {
            const message = `first${LINE_SEPARATOR}second${PARAGRAPH_SEPARATOR}third`;

            expect(LogMessageSanitiser.sanitise(message)).toBe("first\\u2028second\\u2029third");
        });
    });

    describe("control character escaping", () => {
        test("escapes the ANSI escape character (0x1B) as \\x1b to defuse terminal manipulation", () => {
            // ESC + `[2J` clears the terminal — an attacker injecting this could
            // wipe a tailing operator's view of earlier log lines.
            const message = `before${ESCAPE}[2Jafter`;

            expect(LogMessageSanitiser.sanitise(message)).toBe("before\\x1b[2Jafter");
        });

        test("escapes the NUL byte as \\x00 to keep log parsers from truncating the line", () => {
            const message = `valid${NUL}hidden`;

            expect(LogMessageSanitiser.sanitise(message)).toBe("valid\\x00hidden");
        });

        test("escapes the DEL control (0x7F) as \\x7f", () => {
            const message = `text${DEL}more`;

            expect(LogMessageSanitiser.sanitise(message)).toBe("text\\x7fmore");
        });

        test("escapes a C1 control character (0x9B, CSI) as \\x9b", () => {
            // Some terminals interpret 0x9B as the start of a control sequence
            // (equivalent to ESC[), so C1 controls are sanitised alongside C0.
            const message = `a${C1_CSI}b`;

            expect(LogMessageSanitiser.sanitise(message)).toBe("a\\x9bb");
        });

        test("escapes form feed (0x0C) and vertical tab (0x0B) as hex sequences", () => {
            const message = `a${VERTICAL_TAB}b${FORM_FEED}c`;

            expect(LogMessageSanitiser.sanitise(message)).toBe("a\\x0bb\\x0cc");
        });
    });

    describe("bidi control escaping", () => {
        test.each(BIDI_CONTROLS)("escapes %s as a visible \\u escape", (_label, codePoint) => {
            const message = `before${String.fromCharCode(codePoint)}after`;

            expect(LogMessageSanitiser.sanitise(message)).toBe(`before${unicodeEscapeOf(codePoint)}after`);
        });

        test("defuses a Trojan Source file name, so the line shows the characters in their real order", () => {
            // Displayed raw, the override would show this name as ending in
            // `.txt`; escaped, the real `.exe` ending is visible.
            const fileName = `invoice${RIGHT_TO_LEFT_OVERRIDE}txt.exe`;

            expect(LogMessageSanitiser.sanitise(`Uploaded ${fileName}`)).toBe("Uploaded invoice\\u202etxt.exe");
        });
    });

    describe("sanitiseJson", () => {
        test("writes each unsafe character JSON.stringify leaves raw as a JSON \\u escape", () => {
            for (const codePoint of UNSAFE_CODE_POINTS_LEFT_BY_JSON)
            {
                const serialised = JSON.stringify(String.fromCharCode(codePoint));

                expect(LogMessageSanitiser.sanitiseJson(serialised)).toBe(`"${unicodeEscapeOf(codePoint)}"`);
            }
        });

        test("parses back to exactly the value that was serialised", () => {
            const value = {
                [`key${C1_CSI}`]: `a${DEL}b${RIGHT_TO_LEFT_OVERRIDE}c${LINE_SEPARATOR}d`,
                list: [`x${PARAGRAPH_SEPARATOR}y`, 42, null],
            };

            const sanitised = LogMessageSanitiser.sanitiseJson(JSON.stringify(value));

            expect(sanitised).not.toMatch(ANY_UNSAFE_CHARACTER);
            expect(JSON.parse(sanitised)).toEqual(value);
        });

        test("leaves the escapes JSON.stringify wrote for the C0 controls as they are", () => {
            // `JSON.stringify` already writes a line feed as `\n` and ESC as
            // `\u001b`; escaping those again would change the parsed value.
            const serialised = JSON.stringify(`first\nsecond${ESCAPE}[2K`);

            expect(LogMessageSanitiser.sanitiseJson(serialised)).toBe(serialised);
            expect(JSON.parse(LogMessageSanitiser.sanitiseJson(serialised))).toBe(`first\nsecond${ESCAPE}[2K`);
        });

        test("keeps an escaped backslash in front of an unsafe character intact", () => {
            // The serialised text is a backslash pair followed by a raw DEL:
            // the new escape must follow the pair, not merge with it.
            const value = `\\${DEL}`;

            const sanitised = LogMessageSanitiser.sanitiseJson(JSON.stringify(value));

            expect(sanitised).toBe('"\\\\\\u007f"');
            expect(JSON.parse(sanitised)).toBe(value);
        });

        test("returns JSON with no unsafe character unchanged, printable Unicode and emoji included", () => {
            const serialised = JSON.stringify({ message: "café 日本語 🚀", count: 3, tags: ["a", "b"] });

            expect(LogMessageSanitiser.sanitiseJson(serialised)).toBe(serialised);
        });
    });

    describe("output guarantees", () => {
        test("the sanitised result never contains any unsafe characters", () => {
            const message = `login\nfailed\rfor${NUL}user${ESCAPE}bob${DEL}end${C1_CSI}${RIGHT_TO_LEFT_OVERRIDE}${LINE_SEPARATOR}`;

            const sanitised = LogMessageSanitiser.sanitise(message);

            expect(sanitised).not.toMatch(ANY_UNSAFE_CHARACTER);
        });
    });
});
