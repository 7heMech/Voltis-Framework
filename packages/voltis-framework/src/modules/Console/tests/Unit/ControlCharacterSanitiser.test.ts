import { describe, expect, test } from "bun:test";

import { ControlCharacterSanitiser } from "@voltis/modules/Console/Io/ControlCharacterSanitiser";

/**
 * The terminal-injection guard: untrusted text echoed back to the
 * terminal (argv tokens quoted in kernel errors, prompt answers) is
 * defanged by removing C0 controls, DEL, and C1 controls — the bytes
 * that introduce ANSI/CSI/OSC escape sequences. Sequence remainders
 * stay visible as plain text so the echo still shows what was passed.
 *
 * Control characters are written as \uXXXX escapes throughout — a raw
 * control byte would turn this file into a git-binary blob.
 */
describe("ControlCharacterSanitiser", () => {
    describe("escape-sequence introducers", () => {
        test("strips ESC so an ANSI colour sequence loses its introducer and the remainder stays visible", () => {
            const sanitised = ControlCharacterSanitiser.sanitise("\u001B[31mdanger\u001B[0m");

            expect(sanitised).toBe("[31mdanger[0m");
            expect(sanitised.includes("\u001B")).toBe(false);
        });

        test("strips the single-byte C1 CSI (U+009B) — the introducer that needs no ESC prefix", () => {
            expect(ControlCharacterSanitiser.sanitise("\u009B2Jwiped")).toBe("2Jwiped");
        });

        test("strips an OSC window-title sequence — the C1 OSC introducer (U+009D) and the BEL terminator both vanish", () => {
            const sanitised = ControlCharacterSanitiser.sanitise("\u009D0;pwned-title\u0007rest");

            expect(sanitised).toBe("0;pwned-titlerest");
        });
    });

    describe("C0 controls, DEL, and line-spoofing characters", () => {
        test("strips NUL and DEL", () => {
            const sanitised = ControlCharacterSanitiser.sanitise("a\u0000b\u007Fc");

            expect(sanitised).toBe("abc");
            expect(sanitised.length).toBe(3);
        });

        test("strips newline, carriage return, and tab — an echoed argv token must not spoof extra terminal lines", () => {
            expect(ControlCharacterSanitiser.sanitise("one\ntwo\rthree\tfour")).toBe("onetwothreefour");
        });

        test("a string of nothing but controls sanitises to the empty string — including both C1 range boundaries", () => {
            expect(ControlCharacterSanitiser.sanitise("\u0000\u0007\u001B\u007F\u0080\u009F")).toBe("");
        });
    });

    describe("printable text passes through untouched", () => {
        test("plain ASCII with quotes and punctuation is returned verbatim", () => {
            const text = 'voltis "make:model" --force=yes!';

            expect(ControlCharacterSanitiser.sanitise(text)).toBe(text);
        });

        test("U+00A0 (no-break space) — the first code point above the C1 range — is preserved", () => {
            const text = "a\u00A0b";

            expect(ControlCharacterSanitiser.sanitise(text)).toBe(text);
            expect(text.charCodeAt(1)).toBe(0xa0);
        });

        test("emoji survive — surrogate pairs sit far outside the control ranges", () => {
            const text = "deploy 🙂💸 done";

            expect(ControlCharacterSanitiser.sanitise(text)).toBe(text);
        });

        test("accented and RTL text pass through — the class removes controls, never legitimate user language", () => {
            const text = "café مرحبا naïve";

            expect(ControlCharacterSanitiser.sanitise(text)).toBe(text);
        });

        test("the empty string round-trips", () => {
            expect(ControlCharacterSanitiser.sanitise("")).toBe("");
        });
    });

    describe("sanitiseMultiline — the layout-preserving variant for block text", () => {
        test("newlines and tabs survive while the escape introducer is stripped", () => {
            const guidance = "Missing .env file.\n\tRun: cp .env.example .env\u001B[31m";

            expect(ControlCharacterSanitiser.sanitiseMultiline(guidance)).toBe(
                "Missing .env file.\n\tRun: cp .env.example .env[31m"
            );
        });

        test("carriage returns are stripped — a lone CR is a line-overwrite primitive, and CRLF collapses to a plain newline", () => {
            const crafted = "shown\roverwritten\r\nnext";

            expect(ControlCharacterSanitiser.sanitiseMultiline(crafted)).toBe("shownoverwritten\nnext");
        });

        test("NUL, DEL, and the single-byte C1 CSI are removed exactly as in the inline variant", () => {
            expect(ControlCharacterSanitiser.sanitiseMultiline("\u0000a\u007Fb\u009Bc")).toBe("abc");
        });

        test("the two variants differ only on layout characters: sanitise() strips the newline this variant keeps", () => {
            expect(ControlCharacterSanitiser.sanitise("a\nb")).toBe("ab");
            expect(ControlCharacterSanitiser.sanitiseMultiline("a\nb")).toBe("a\nb");
        });
    });

    test("sanitising is idempotent — a second pass changes nothing", () => {
        const once = ControlCharacterSanitiser.sanitise("\u001B[31mx\u0000y");

        expect(ControlCharacterSanitiser.sanitise(once)).toBe(once);
    });
});
