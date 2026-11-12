import { describe, expect, test } from "bun:test";

import { FailureText } from "@voltis/modules/Queue/Internal/FailureText";

/**
 * `FailureText.prepare()` makes an error's text safe to store in a
 * failed job's row: a job must never be left unrecorded because its
 * failure could not be written. A lone surrogate has no UTF-8 form, so
 * the query builder refuses to bind it, and Postgres text refuses a NUL,
 * so the first is made well-formed and the second removed; and the text is
 * cut to a UTF-8 byte budget on a code-point boundary, so a cut never
 * leaves half a character behind.
 */

const MAXIMUM_BYTES = FailureText.MAXIMUM_BYTES;

const TRUNCATION_NOTE = " \u2026 (truncated)";

const NOTE_BYTES = Buffer.byteLength(TRUNCATION_NOTE, "utf8");

const SMILE = "\u{1F642}";

function utf8BytesOf(text: string): number
{
    return Buffer.byteLength(text, "utf8");
}

/** What was kept of the text before the truncation note, failing when there is no note. */
function keptBefore(prepared: string): string
{
    expect(prepared.endsWith(TRUNCATION_NOTE)).toBe(true);

    return prepared.slice(0, -TRUNCATION_NOTE.length);
}

describe("text that needs nothing", () =>
{
    test("ordinary text comes back as it was", () =>
    {
        const message = "Payment provider refused the charge: card declined (code 51).";

        expect(FailureText.prepare(message)).toBe(message);
    });

    test("the empty string comes back empty", () =>
    {
        expect(FailureText.prepare("")).toBe("");
    });

    test("emoji, combining marks and other well-formed text outside ASCII come back as they were", () =>
    {
        const message = `R\u00E9servation \u00E9chou\u00E9e ${SMILE} cafe\u0301 \u4E2D\u6587`;

        expect(FailureText.prepare(message)).toBe(message);
    });

    test("control characters other than NUL are kept, since Postgres text stores them; a terminal sanitises them where it shows them", () =>
    {
        const message = "line one\nline two\ttabbed\x01\x1B[31m\x7F";

        expect(FailureText.prepare(message)).toBe(message);
    });
});

describe("what Postgres text cannot store", () =>
{
    test.each([
        ["a lone high surrogate between letters", "a\uD800b", "a\uFFFDb"],
        ["a lone low surrogate between letters", "a\uDC00b", "a\uFFFDb"],
        ["a high surrogate cut off at the end", `stack overflow at ${SMILE.slice(0, 1)}`, "stack overflow at \uFFFD"],
        ["a pair in the wrong order", "\uDE42\uD83D", "\uFFFD\uFFFD"],
    ])("%s is replaced with U+FFFD, so the text is well-formed", (_, message, expected) =>
    {
        const prepared = FailureText.prepare(message);

        expect(prepared).toBe(expected);
        expect(prepared.isWellFormed()).toBe(true);
    });

    test("a NUL is removed, wherever it is", () =>
    {
        expect(FailureText.prepare("a\x00b")).toBe("ab");
        expect(FailureText.prepare("\x00leading and trailing\x00")).toBe("leading and trailing");
        expect(FailureText.prepare("\x00\x00\x00")).toBe("");
    });

    test("a surrogate is repaired before a NUL is removed, so removing the NUL never joins two halves into a character that was not sent", () =>
    {
        // High half, NUL, low half: repaired first, each half is lone and
        // becomes U+FFFD. Removing the NUL first would make an emoji.
        const halvesAroundNul = `${SMILE.slice(0, 1)}\x00${SMILE.slice(1)}`;

        expect(FailureText.prepare(halvesAroundNul)).toBe("\uFFFD\uFFFD");
    });
});

describe("the UTF-8 byte budget", () =>
{
    test("the budget is one mebibyte of UTF-8", () =>
    {
        expect(MAXIMUM_BYTES).toBe(1024 * 1024);
        expect(NOTE_BYTES).toBe(16);
    });

    test("text of exactly the budget is kept whole, with no note", () =>
    {
        const message = "a".repeat(MAXIMUM_BYTES);

        expect(FailureText.prepare(message)).toBe(message);
    });

    test("text a byte past the budget is cut, ending with the note, and fills the budget exactly", () =>
    {
        const message = "a".repeat(MAXIMUM_BYTES + 1);
        const prepared = FailureText.prepare(message);

        expect(keptBefore(prepared)).toBe("a".repeat(MAXIMUM_BYTES - NOTE_BYTES));
        expect(utf8BytesOf(prepared)).toBe(MAXIMUM_BYTES);
    });

    test("the budget counts bytes, not characters: two-byte letters are cut at half the count", () =>
    {
        const message = "\u00E9".repeat(MAXIMUM_BYTES);
        const prepared = FailureText.prepare(message);

        expect(message.length).toBe(MAXIMUM_BYTES);
        expect(keptBefore(prepared)).toBe("\u00E9".repeat((MAXIMUM_BYTES - NOTE_BYTES) / 2));
        expect(utf8BytesOf(prepared)).toBe(MAXIMUM_BYTES);
    });

    test("an emoji that would not fit whole is left out, never cut in half", () =>
    {
        // One ASCII byte shifts the four-byte emoji off the budget's
        // boundary, so the last one would straddle it.
        const emojiThatFit = Math.floor((MAXIMUM_BYTES - NOTE_BYTES - 1) / 4);
        const message = `a${SMILE.repeat(emojiThatFit + 10)}`;
        const prepared = FailureText.prepare(message);

        expect(keptBefore(prepared)).toBe(`a${SMILE.repeat(emojiThatFit)}`);
        expect(prepared.isWellFormed()).toBe(true);
        expect(utf8BytesOf(prepared)).toBe(1 + emojiThatFit * 4 + NOTE_BYTES);
        expect(utf8BytesOf(prepared)).toBeLessThanOrEqual(MAXIMUM_BYTES);
    });

    test("a three-byte character that would not fit whole is left out the same way", () =>
    {
        const charactersThatFit = Math.floor((MAXIMUM_BYTES - NOTE_BYTES - 2) / 3);
        const message = `ab${"\u4E2D".repeat(charactersThatFit + 1_000)}`;

        expect(keptBefore(FailureText.prepare(message))).toBe(`ab${"\u4E2D".repeat(charactersThatFit)}`);
    });

    test("the cut is on a code-point boundary, not a grapheme one: a combining mark may lose its letter, and the text stays well-formed", () =>
    {
        // "e" then U+0301 is three bytes. After one ASCII byte, the
        // budget less the note leaves two bytes for the last pair: its
        // "e" fits, and its two-byte accent does not.
        const message = `x${"e\u0301".repeat(MAXIMUM_BYTES)}`;
        const kept = keptBefore(FailureText.prepare(message));

        expect(kept.endsWith("e")).toBe(true);
        expect(kept.isWellFormed()).toBe(true);
        expect(utf8BytesOf(kept)).toBe(MAXIMUM_BYTES - NOTE_BYTES - 1);
    });

    test("a NUL is removed before the text is measured, so text that fits once it is gone is kept whole", () =>
    {
        const message = `${"a".repeat(MAXIMUM_BYTES)}\x00`;

        expect(FailureText.prepare(message)).toBe("a".repeat(MAXIMUM_BYTES));
    });

    test("a repaired surrogate is measured as the three bytes U+FFFD takes", () =>
    {
        const fitsWhole = `${"a".repeat(MAXIMUM_BYTES - 3)}\uD800`;
        const oneByteOver = `${"a".repeat(MAXIMUM_BYTES - 2)}\uD800`;

        expect(FailureText.prepare(fitsWhole)).toBe(`${"a".repeat(MAXIMUM_BYTES - 3)}\uFFFD`);
        expect(FailureText.prepare(oneByteOver).endsWith(TRUNCATION_NOTE)).toBe(true);
        expect(utf8BytesOf(FailureText.prepare(oneByteOver))).toBeLessThanOrEqual(MAXIMUM_BYTES);
    });

    test("text many times the budget, with lone surrogates and NULs through it, comes out well-formed, NUL-free and within the budget", () =>
    {
        const message = `x\uD800\x00${SMILE}`.repeat(MAXIMUM_BYTES / 2);
        const prepared = FailureText.prepare(message);

        expect(prepared.isWellFormed()).toBe(true);
        expect(prepared.includes("\x00")).toBe(false);
        expect(utf8BytesOf(prepared)).toBeLessThanOrEqual(MAXIMUM_BYTES);
        expect(prepared.endsWith(TRUNCATION_NOTE)).toBe(true);
    });
});
