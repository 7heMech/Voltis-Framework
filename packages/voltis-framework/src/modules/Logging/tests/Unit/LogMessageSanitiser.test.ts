import { describe, expect, test } from "bun:test";

import { LogMessageSanitiser } from "@voltis/modules/Logging/LogMessageSanitiser";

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

describe("LogMessageSanitiser", () => {
    describe("safe input", () => {
        test("returns plain ASCII messages unchanged", () => {
            const message = "User 42 signed in from 192.168.1.10";

            expect(LogMessageSanitiser.sanitise(message)).toBe(message);
        });

        test("returns the empty string unchanged", () => {
            expect(LogMessageSanitiser.sanitise("")).toBe("");
        });

        test("preserves printable Unicode (accents, CJK, emoji)", () => {
            // Non-control characters must pass through verbatim — sanitisation
            // is only concerned with characters that break log line framing or
            // manipulate terminals.
            const message = "cafe accent, CJK glyphs, emoji rocket all welcome";

            expect(LogMessageSanitiser.sanitise(message)).toBe(message);
        });

        test("preserves tab characters because they do not break log parsers", () => {
            const message = "key\tvalue\tnext";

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

    describe("output guarantees", () => {
        test("the sanitised result never contains any unsafe characters", () => {
            const message = `login\nfailed\rfor${NUL}user${ESCAPE}bob${DEL}end`;

            const sanitised = LogMessageSanitiser.sanitise(message);

            // eslint-disable-next-line no-control-regex
            expect(sanitised).not.toMatch(/[\x00-\x08\x0A-\x1F\x7F-\x9F]/);
        });
    });
});
