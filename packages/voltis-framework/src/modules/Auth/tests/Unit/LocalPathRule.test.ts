import { describe, expect, test } from "bun:test";

import { LocalPathRule } from "@voltis/modules/Auth/Internal/LocalPathRule";

/**
 * The one rule for every address the Auth module sends a browser to: the
 * pages in `config/auth.ts`, checked at boot, and the `next` path a
 * guest's redirect carries, checked when written and when read. A path it
 * lets through that a browser reads as another site's address is an open
 * redirect, so each form a browser could turn into `//host` is tried
 * here, beside the type-domain values a stored or submitted path can
 * hold.
 */

const MAXIMUM_BYTES = LocalPathRule.MAXIMUM_BYTES;

describe("LocalPathRule.accepts — paths inside the app", () =>
{
    test.each([
        ["the root", "/"],
        ["a page", "/sign-in"],
        ["a nested page", "/profile/activity"],
        ["a path with a query", "/orders?page=2&sort=desc"],
        ["a path with a fragment", "/help#account"],
        ["a path with an encoded slash, which a browser does not decode in the path", "/a%2Fb"],
        ["a path with a colon after the first segment", "/notes/12:30"],
        ["a path with a dot segment", "/a/../b"],
        ["a path with letters outside ASCII", "/café"],
        ["a path holding an emoji, a surrogate pair", "/\u{1F642}"],
    ])("%s is accepted", (_label, path) =>
    {
        expect(LocalPathRule.accepts(path)).toBe(true);
    });

    test("a path of exactly 2,048 bytes is accepted", () =>
    {
        const path = `/${"a".repeat(MAXIMUM_BYTES - 1)}`;

        expect(Buffer.byteLength(path, "utf8")).toBe(MAXIMUM_BYTES);
        expect(LocalPathRule.accepts(path)).toBe(true);
    });
});

describe("LocalPathRule.accepts — what a browser could read as another site", () =>
{
    test.each([
        ["a scheme-relative address", "//evil.example"],
        ["three slashes", "///evil.example"],
        ["a full https address", "https://evil.example/"],
        ["a javascript: address", "javascript:alert(1)"],
        ["a data: address", "data:text/html,hi"],
        ["a path with no leading slash", "sign-in"],
        ["a backslash after the slash, which a browser reads as a second slash", "/\\evil.example"],
        ["a backslash later in the path", "/a\\b"],
        ["a tab after the slash, which a browser removes to leave //", "/\t/evil.example"],
        ["a line feed after the slash", "/\n/evil.example"],
        ["a carriage return after the slash", "/\r/evil.example"],
        ["a NUL", "/a\x00b"],
        ["a DEL", "/a\x7Fb"],
        ["a C1 control, NEL", "/a\x85b"],
        ["the last C1 control", "/a\x9Fb"],
        ["a leading space before the slash", " /sign-in"],
        ["the empty string", ""],
    ])("%s is refused", (_label, path) =>
    {
        expect(LocalPathRule.accepts(path)).toBe(false);
    });

    test.each(Array.from({ length: 32 }, (_, codePoint) => codePoint))("the C0 control U+%i inside a path is refused", (codePoint) =>
    {
        expect(LocalPathRule.accepts(`/a${String.fromCharCode(codePoint)}b`)).toBe(false);
    });

    test("a path of 2,049 bytes is refused", () =>
    {
        expect(LocalPathRule.accepts(`/${"a".repeat(MAXIMUM_BYTES)}`)).toBe(false);
    });

    test("the limit counts UTF-8 bytes, not characters: 1,025 two-byte letters fit in characters and are refused", () =>
    {
        const path = `/${"é".repeat(1024)}`;

        expect(path.length).toBeLessThan(MAXIMUM_BYTES);
        expect(Buffer.byteLength(path, "utf8")).toBe(MAXIMUM_BYTES + 1);
        expect(LocalPathRule.accepts(path)).toBe(false);
    });

    test.each([
        ["a lone high surrogate", "/a\uD83D"],
        ["a lone low surrogate", "/a\uDE42"],
    ])("text that is not well formed, %s, is refused, since it has no UTF-8 form to send", (_label, path) =>
    {
        expect(LocalPathRule.accepts(path)).toBe(false);
    });

    test.each([
        ["null", null],
        ["undefined", undefined],
        ["a number", 42],
        ["an array holding a path", ["/sign-in"]],
        ["an object", { path: "/sign-in" }],
        ["a URL object", new URL("https://app.test/sign-in")],
        ["a String object", new String("/sign-in")],
    ])("a value that is not text, %s, is refused", (_label, candidate) =>
    {
        expect(LocalPathRule.accepts(candidate)).toBe(false);
    });
});

describe("LocalPathRule.REQUIREMENT", () =>
{
    test("says what a path must be, with the byte limit, for the error that refuses a page at boot", () =>
    {
        expect(LocalPathRule.REQUIREMENT).toBe(
            "must be a path inside the app: text that begins with one '/', holds no backslash and no control character, " +
            "and is at most 2048 bytes long."
        );
    });
});
