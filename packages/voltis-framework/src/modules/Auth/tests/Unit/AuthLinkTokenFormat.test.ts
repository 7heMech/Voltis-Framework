import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { AuthLinkTokenFormat } from "#voltis/modules/Auth/Links/AuthLinkTokenFormat";

/**
 * The token a mailed link carries: how one is made, and how a candidate
 * a request brings is judged before any query is run with it.
 *
 * Only a token's hash is stored, so these cases pin that the hash is the
 * SHA-512 of the token, computed here independently, that a token has
 * 32 random bytes behind it, and that a candidate of any other shape
 * gives no hash at all, so it never reaches a statement.
 */

/** The base64url alphabet, which is all a token may hold. */
const URL_SAFE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** A token in the shape the format makes, fixed so a case can alter it by one character. */
const WELL_FORMED_TOKEN = "QEwKd6HsWsy5E5SknoXGWeHtmgcFyr5lbnexVTyz9jI";

/** The SHA-512 of `text`, as lower-case hex, computed without the framework. */
function sha512HexOf(text: string): string
{
    return createHash("sha512").update(text, "utf8").digest("hex");
}

/** `WELL_FORMED_TOKEN` with its last character replaced by `replacement`. */
function wellFormedTokenEndingIn(replacement: string): string
{
    return `${WELL_FORMED_TOKEN.slice(0, -1)}${replacement}`;
}

describe("AuthLinkTokenFormat.generate()", () =>
{
    test("makes a token of 43 base64url characters, which is 32 random bytes with no padding", () =>
    {
        const { token } = AuthLinkTokenFormat.generate();

        expect(token).toMatch(TOKEN_SHAPE);
        expect(Buffer.from(token, "base64url")).toHaveLength(32);
    });

    test("hands back the hash the token is stored as, the SHA-512 of the token, which never holds the token itself", () =>
    {
        const { token, hash } = AuthLinkTokenFormat.generate();

        expect(hash).toBe(sha512HexOf(token));
        expect(hash).not.toContain(token);
    });

    test("makes a different token each time, so a link's token says nothing about the next one", () =>
    {
        const tokens = Array.from({ length: 200 }, () => AuthLinkTokenFormat.generate().token);

        expect(new Set(tokens).size).toBe(tokens.length);
    });

    test("draws its characters from the whole URL-safe alphabet, so a token is not a narrower encoding such as hex", () =>
    {
        // 200 tokens hold 8,600 characters, so a character the format can
        // draw is missed with a chance of about 1 in 10^58.
        const charactersSeen = new Set(Array.from({ length: 200 }, () => AuthLinkTokenFormat.generate().token).join(""));

        expect([...charactersSeen].sort().join("")).toBe([...URL_SAFE_ALPHABET].sort().join(""));
    });
});

describe("AuthLinkTokenFormat.hashOfCandidate() — a token a request brought, judged before any query", () =>
{
    test("a token of the right shape gives the hash it was stored as, so the stored row is found by it", () =>
    {
        const { token, hash } = AuthLinkTokenFormat.generate();

        expect(AuthLinkTokenFormat.hashOfCandidate(token)).toBe(hash);
        expect(AuthLinkTokenFormat.hashOfCandidate(WELL_FORMED_TOKEN)).toBe(sha512HexOf(WELL_FORMED_TOKEN));
    });

    test("a token that differs only in letter case gives another hash, since base64url tells the cases apart", () =>
    {
        const swappedCase = [...WELL_FORMED_TOKEN]
            .map((character) => character === character.toUpperCase() ? character.toLowerCase() : character.toUpperCase())
            .join("");

        expect(AuthLinkTokenFormat.hashOfCandidate(swappedCase)).toBe(sha512HexOf(swappedCase));
        expect(AuthLinkTokenFormat.hashOfCandidate(swappedCase)).not.toBe(sha512HexOf(WELL_FORMED_TOKEN));
    });

    test.each([
        ["one character short", WELL_FORMED_TOKEN.slice(0, -1)],
        ["one character over", `${WELL_FORMED_TOKEN}A`],
        ["with the padding standard base64 adds", wellFormedTokenEndingIn("=")],
        ["with standard base64's +", wellFormedTokenEndingIn("+")],
        ["with standard base64's /", wellFormedTokenEndingIn("/")],
        ["with a full stop", wellFormedTokenEndingIn(".")],
        ["with a space after it", `${WELL_FORMED_TOKEN} `],
        ["with a space before it", ` ${WELL_FORMED_TOKEN}`],
        ["with a line break after it", `${WELL_FORMED_TOKEN}\n`],
        ["percent-encoded", encodeURIComponent(wellFormedTokenEndingIn("="))],
        ["with a letter outside ASCII", wellFormedTokenEndingIn("\u00E9")],
        ["with a lone surrogate", wellFormedTokenEndingIn("\uD800")],
        ["with a NUL character", wellFormedTokenEndingIn("\x00")],
        ["empty", ""],
    ])("a candidate %s cannot be a token, so it gives no hash and no query is run with it", (_description, candidate) =>
    {
        expect(AuthLinkTokenFormat.hashOfCandidate(candidate)).toBeNull();
    });

    test.each([
        ["a number", 12345],
        ["null", null],
        ["undefined", undefined],
        ["an object holding a token", { token: WELL_FORMED_TOKEN }],
        ["an array holding a token", [WELL_FORMED_TOKEN]],
        ["a String object holding a token", new String(WELL_FORMED_TOKEN)],
        ["true", true],
    ])("a candidate that is not text, such as %s, gives no hash", (_description, candidate) =>
    {
        expect(AuthLinkTokenFormat.hashOfCandidate(candidate)).toBeNull();
    });
});
