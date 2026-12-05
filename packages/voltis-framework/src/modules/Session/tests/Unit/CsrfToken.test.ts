import { describe, expect, spyOn, test } from "bun:test";

import { Hasher } from "@voltis/modules/Hashing/Hasher";
import { CsrfToken } from "@voltis/modules/Session/Csrf/CsrfToken";
import { CsrfTokenMask } from "@voltis/modules/Session/Csrf/CsrfTokenMask";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import type { RequestSession } from "@voltis/modules/Session/RequestSession";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";
import type { PlainDataValue } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";

/**
 * `CsrfToken` makes a session's CSRF token and says whether a value is
 * shaped like one. A session's stored values come from outside the
 * process (a row can be edited by hand), so the token is only ever used
 * once its shape is checked. These cases pin the shape a token is made
 * in, the values the check refuses, and what a session does with a stored
 * value of another shape: it reads as no token, nothing verifies against
 * it, and the next token asked for replaces it.
 */

/** 32 bytes as unpadded base64url. */
const TOKEN_SHAPE: RegExp = /^[A-Za-z0-9_-]{43}$/u;

/**
 * A token as `CsrfToken.generate()` makes one, for the cases that change
 * one character of it. Its last character carries two bits no byte
 * reaches, and they are zero, as they are in every token made from bytes.
 */
const WELL_FORMED_TOKEN: string = "q3Zx-0_Lm9pQrS7tUvWxYz012345abcdefGHIJKLMNM";

/**
 * The same token with its last character's two unread bits set: text
 * that reads back as the same 32 bytes, and that no token made from bytes
 * is ever written as.
 */
const TOKEN_WITH_UNREAD_BITS_SET: string = "q3Zx-0_Lm9pQrS7tUvWxYz012345abcdefGHIJKLMNP";

/**
 * The session a request to the form's page sees, read from a stored
 * session that holds `storedToken` under the token's key, as a row
 * edited by hand would hold it.
 */
async function sessionHoldingStoredToken(storedToken: PlainDataValue): Promise<RequestSession>
{
    const wiring = SessionTestWiring.create();
    const seeded = await wiring.withSession({ values: { [SessionFrameworkKeys.CSRF_TOKEN]: storedToken } });
    const context = wiring.context(wiring.request("/form", { cookieHeader: seeded.cookieHeader }));

    await wiring.lifecycle.start(context);

    return context.session;
}

describe("CsrfToken.generate() — the token a session stores", () =>
{
    test("is 43 characters of base64url, the unpadded form of exactly 32 bytes, so it reads back as the bytes it was made from", () =>
    {
        const token = CsrfToken.generate();
        const bytes = Buffer.from(token, "base64url");

        expect(token).toMatch(TOKEN_SHAPE);
        expect(bytes.byteLength).toBe(CsrfToken.BYTE_LENGTH);
        expect(bytes.toString("base64url")).toBe(token);
    });

    test("is made from 32 bytes of the framework's own random source, never a weaker one", () =>
    {
        const randomString = spyOn(Hasher, "randomString");

        try
        {
            const token = CsrfToken.generate();

            expect(randomString.mock.calls).toEqual([[32]]);
            expect(randomString.mock.results[0]?.value).toBe(token);
        }
        finally
        {
            randomString.mockRestore();
        }
    });

    test("differs at every call, so no two sessions share a token", () =>
    {
        const tokens = new Set(Array.from({ length: 1_000 }, () => CsrfToken.generate()));

        expect(tokens.size).toBe(1_000);
    });

    test("is always a value isWellFormed() accepts", () =>
    {
        for (let made = 0; made < 200; made++)
        {
            expect(CsrfToken.isWellFormed(CsrfToken.generate())).toBe(true);
        }
    });
});

describe("CsrfToken.isWellFormed() — what a stored value must be to be used as a token", () =>
{
    test.each([
        ["a token as generate() makes one", WELL_FORMED_TOKEN],
        ["43 of the first letter of the alphabet, the text of 32 zero bytes", "A".repeat(43)],
        ["the text of 32 bytes of 0xFF, underscores but for its last character", Buffer.alloc(32, 0xFF).toString("base64url")],
    ])("accepts %s", (_label, value) =>
    {
        expect(CsrfToken.isWellFormed(value)).toBe(true);
    });

    test.each([
        ["an empty string", ""],
        ["one character short", WELL_FORMED_TOKEN.slice(0, 42)],
        ["one character over", `${WELL_FORMED_TOKEN}A`],
        ["a '+', which plain base64 uses and base64url does not", `+${WELL_FORMED_TOKEN.slice(1)}`],
        ["a '/', which plain base64 uses and base64url does not", `/${WELL_FORMED_TOKEN.slice(1)}`],
        ["the padding '=' a token is written without", `${WELL_FORMED_TOKEN.slice(0, 42)}=`],
        ["a space", ` ${WELL_FORMED_TOKEN.slice(1)}`],
        ["a letter outside ASCII", `\u00E9${WELL_FORMED_TOKEN.slice(1)}`],
        ["a full-width letter, which looks like an ASCII one", `\uFF21${WELL_FORMED_TOKEN.slice(1)}`],
        ["a NUL", `\x00${WELL_FORMED_TOKEN.slice(1)}`],
        ["a lone surrogate", `\uD800${WELL_FORMED_TOKEN.slice(1)}`],
        ["a line break after a well-formed token", `${WELL_FORMED_TOKEN}\n`],
        ["the token in its 86-character disguise", CsrfTokenMask.disguise(WELL_FORMED_TOKEN)],
    ])("refuses a string with %s", (_label, value) =>
    {
        expect(CsrfToken.isWellFormed(value)).toBe(false);
    });

    test.each([
        ["a number", 42],
        ["a bigint", 42n],
        ["null", null],
        ["undefined", undefined],
        ["true", true],
        ["an array holding a well-formed token", [WELL_FORMED_TOKEN]],
        ["an object holding a well-formed token", { token: WELL_FORMED_TOKEN }],
        ["a String object wrapping a well-formed token", new String(WELL_FORMED_TOKEN)],
        ["the token's 32 bytes", Buffer.from(WELL_FORMED_TOKEN, "base64url")],
    ])("refuses %s, which is not text", (_label, value) =>
    {
        expect(CsrfToken.isWellFormed(value)).toBe(false);
    });
});

describe("A stored value under the token's key that is not shaped like a token", () =>
{
    SessionTestWiring.installIsolation();

    const STORED_VALUES_OF_ANOTHER_SHAPE: readonly (readonly [string, PlainDataValue])[] = [
        ["an empty string", ""],
        ["text one character short of a token", WELL_FORMED_TOKEN.slice(0, 42)],
        ["text one character longer than a token", `${WELL_FORMED_TOKEN}A`],
        ["43 characters holding a '+'", `+${WELL_FORMED_TOKEN.slice(1)}`],
        ["43 characters holding a letter outside ASCII", `\u00E9${WELL_FORMED_TOKEN.slice(1)}`],
        ["a number", 42],
        ["null", null],
        ["true", true],
        ["a list holding a well-formed token", [WELL_FORMED_TOKEN]],
        ["an object holding a well-formed token", { token: WELL_FORMED_TOKEN }],
    ];

    test.each(STORED_VALUES_OF_ANOTHER_SHAPE)("%s reads as no token: neither the value nor a disguise of it verifies", async (_label, storedValue) =>
    {
        const session = await sessionHoldingStoredToken(storedValue);
        const candidates: unknown[] = [storedValue];

        if (typeof storedValue === "string")
        {
            // A disguise of the stored text is the candidate a session that
            // used the stored value as it is would accept.
            candidates.push(CsrfTokenMask.disguise(storedValue));
        }

        for (const candidate of candidates)
        {
            expect(session.verifyCsrfToken(candidate)).toBe(false);
        }
    });

    test.each(STORED_VALUES_OF_ANOTHER_SHAPE)("%s is replaced by the next token asked for, whose disguise then verifies", async (_label, storedValue) =>
    {
        const session = await sessionHoldingStoredToken(storedValue);
        const disguise = session.csrfToken();
        const replacement = CsrfTokenMask.reveal(disguise);

        // Were the stored value used as it is, the page would be sent a
        // disguise of it that no later request could ever pass with.
        expect(CsrfToken.isWellFormed(replacement)).toBe(true);
        expect(replacement).not.toEqual(storedValue);
        expect(session.verifyCsrfToken(disguise)).toBe(true);
        expect(session.csrfToken()).not.toBe(disguise);
        expect(CsrfTokenMask.reveal(session.csrfToken())).toBe(replacement);
    });

    test("a stored token whose last character carries bits no made token has is replaced too, since no disguise of it could ever verify", async () =>
    {
        const session = await sessionHoldingStoredToken(TOKEN_WITH_UNREAD_BITS_SET);
        const disguise = session.csrfToken();

        // A disguise carries the token's bytes, which read back as the
        // text a made token has, so a page sent a disguise of this stored
        // text could never send a request the check accepts.
        expect(Buffer.from(TOKEN_WITH_UNREAD_BITS_SET, "base64url").toString("base64url")).toBe(WELL_FORMED_TOKEN);
        expect(session.verifyCsrfToken(disguise)).toBe(true);
    });

    test("a well-formed stored token is kept: asking for a token answers a disguise of it, and makes no new one", async () =>
    {
        const session = await sessionHoldingStoredToken(WELL_FORMED_TOKEN);
        const disguise = session.csrfToken();

        expect(CsrfTokenMask.reveal(disguise)).toBe(WELL_FORMED_TOKEN);
        expect(session.verifyCsrfToken(disguise)).toBe(true);
    });
});
