import { describe, expect, test } from "bun:test";

import { ControlCharacterSanitiser } from "#voltis/modules/Console/Io/ControlCharacterSanitiser";

import { TerminalTextSanitiser } from "../src/TerminalTextSanitiser";

/**
 * The command's own sanitiser, which it needs because it runs before the
 * framework is installed. It must remove exactly what the framework's
 * `ControlCharacterSanitiser` removes, so the two are compared over every
 * UTF-16 code unit, lone surrogates included, and a sample beyond them.
 */

/** Every UTF-16 code unit, in order, then a character from beyond the first plane. */
function everyCodeUnit(): string
{
    const codeUnits: string[] = [];

    for (let codeUnit = 0; codeUnit <= 0xFFFF; codeUnit++)
    {
        codeUnits.push(String.fromCharCode(codeUnit));
    }

    return `${codeUnits.join("")}\u{1F642}\u{10FFFF}`;
}

describe("TerminalTextSanitiser", () =>
{
    const allText = everyCodeUnit();

    test("sanitise() removes exactly what the framework's sanitise() removes", () =>
    {
        expect(TerminalTextSanitiser.sanitise(allText)).toBe(ControlCharacterSanitiser.sanitise(allText));
    });

    test("sanitiseMultiline() removes exactly what the framework's sanitiseMultiline() removes", () =>
    {
        expect(TerminalTextSanitiser.sanitiseMultiline(allText)).toBe(ControlCharacterSanitiser.sanitiseMultiline(allText));
    });

    test("an escape sequence loses its escape character and keeps the rest as text", () =>
    {
        expect(TerminalTextSanitiser.sanitise("a\x1B[31mb\x9B2J")).toBe("a[31mb2J");
    });

    test("sanitise() removes newlines and tabs, and sanitiseMultiline() keeps them and removes a carriage return", () =>
    {
        expect(TerminalTextSanitiser.sanitise("a\nb\tc\r\n")).toBe("abc");
        expect(TerminalTextSanitiser.sanitiseMultiline("a\nb\tc\r\n")).toBe("a\nb\tc\n");
    });
});
