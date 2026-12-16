import { describe, expect, spyOn, test } from "bun:test";

import { Hasher } from "#voltis/modules/Hashing/Hasher";
import { CsrfToken } from "#voltis/modules/Session/Csrf/CsrfToken";
import { CsrfTokenMask } from "#voltis/modules/Session/Csrf/CsrfTokenMask";
import type { RequestSession } from "#voltis/modules/Session/RequestSession";
import { SessionTestWiring } from "#voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * `CsrfTokenMask` disguises a session's one CSRF token for each response
 * and undoes the disguise of a token a request sends back. A token that
 * reads as different text in every response gives someone measuring the
 * size of compressed pages nothing to work out. These cases pin the
 * disguise's layout (32 fresh random bytes, then the token combined with
 * them), that every disguise of a token reveals that token and only that
 * one, the four bits of the last character nothing reads, which
 * candidates are not a disguise at all, and that only a well-formed
 * disguise ever reaches the session's constant-time comparison.
 */

/** 64 bytes as unpadded base64url: the random bytes, then the combined token. */
const DISGUISE_SHAPE: RegExp = /^[A-Za-z0-9_-]{86}$/u;

/** The base64url alphabet, in the order each character's six bits count up. */
const BASE64URL_ALPHABET: string = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** The character `bitMask` away from `character` in the alphabet: the character whose bits differ from it exactly in `bitMask`. */
function characterDifferingBy(character: string, bitMask: number): string
{
    const index = BASE64URL_ALPHABET.indexOf(character);

    if (index === -1)
    {
        throw new Error(`'${character}' is not a base64url character.`);
    }

    return BASE64URL_ALPHABET[index ^ bitMask] as string;
}

/** `disguise` with the character at `position` replaced by the one `bitMask` away from it. */
function withCharacterChanged(disguise: string, position: number, bitMask: number): string
{
    return `${disguise.slice(0, position)}${characterDifferingBy(disguise[position] as string, bitMask)}${disguise.slice(position + 1)}`;
}

/** A guest's session, as a request with no session cookie sees it, holding a token. */
async function sessionWithToken(): Promise<RequestSession>
{
    const wiring = SessionTestWiring.create();
    const context = wiring.context(wiring.request("/form"));

    await wiring.lifecycle.start(context);
    context.session.csrfToken();

    return context.session;
}

describe("CsrfTokenMask.disguise() — the text a response carries", () =>
{
    test("is 86 characters of base64url, the unpadded form of 64 bytes", () =>
    {
        const disguise = CsrfTokenMask.disguise(CsrfToken.generate());

        expect(disguise).toMatch(DISGUISE_SHAPE);
        expect(Buffer.from(disguise, "base64url").byteLength).toBe(64);
    });

    test("is 32 fresh random bytes, then the token's 32 bytes each combined (XOR) with the random byte at the same place", () =>
    {
        const token = CsrfToken.generate();
        const tokenBytes = Buffer.from(token, "base64url");
        const randomBytes = Buffer.from(Array.from({ length: 32 }, (_, index) => (index * 37 + 11) % 256));
        const drawRandomBytes = spyOn(Hasher, "randomBytes").mockReturnValue(randomBytes);

        try
        {
            const disguiseBytes = Buffer.from(CsrfTokenMask.disguise(token), "base64url");
            const combined = Buffer.from(tokenBytes.map((tokenByte, index) => tokenByte ^ (randomBytes[index] as number)));

            expect(drawRandomBytes.mock.calls).toEqual([[32]]);
            expect(disguiseBytes.subarray(0, 32)).toEqual(randomBytes);
            expect(disguiseBytes.subarray(32)).toEqual(combined);
        }
        finally
        {
            drawRandomBytes.mockRestore();
        }
    });

    test("differs at every call for one token, and never holds the token's own text", () =>
    {
        const token = CsrfToken.generate();
        const disguises = Array.from({ length: 200 }, () => CsrfTokenMask.disguise(token));

        expect(new Set(disguises).size).toBe(200);
        expect(disguises.filter((disguise) => disguise.includes(token))).toEqual([]);
    });
});

describe("CsrfTokenMask.reveal() — the token a disguise stands for", () =>
{
    test("every disguise of a token reveals that token", () =>
    {
        for (let made = 0; made < 100; made++)
        {
            const token = CsrfToken.generate();

            expect([CsrfTokenMask.reveal(CsrfTokenMask.disguise(token)), CsrfTokenMask.reveal(CsrfTokenMask.disguise(token))]).toEqual([token, token]);
        }
    });

    test.each([
        ["32 zero bytes", Buffer.alloc(32, 0x00).toString("base64url")],
        ["32 bytes of 0xFF", Buffer.alloc(32, 0xFF).toString("base64url")],
    ])("a token of %s reveals itself, so no byte value is lost in the combining", (_label, token) =>
    {
        expect(CsrfTokenMask.reveal(CsrfTokenMask.disguise(token))).toBe(token);
    });

    test("a disguise of another token reveals that other token, never the one it is compared with", () =>
    {
        const sessionToken = CsrfToken.generate();
        const anotherToken = CsrfToken.generate();

        expect(CsrfTokenMask.reveal(CsrfTokenMask.disguise(anotherToken))).toBe(anotherToken);
        expect(CsrfTokenMask.reveal(CsrfTokenMask.disguise(anotherToken))).not.toBe(sessionToken);
    });

    test.each([
        ["the first", 0],
        ["the last of the random bytes' own characters", 41],
        ["the one that holds the end of the random bytes and the start of the combined token", 42],
        ["the first wholly in the combined token", 43],
        ["the one before the last", 84],
    ])("changing any one of a character's bits, at %s position, reveals another token", (_label, position) =>
    {
        const token = CsrfToken.generate();
        const disguise = CsrfTokenMask.disguise(token);

        // Each character carries six bits; flipping the lowest is enough
        // to reach another token everywhere but at the last character.
        for (const bitMask of [0b000001, 0b100000])
        {
            const changed = withCharacterChanged(disguise, position, bitMask);

            expect(changed).toMatch(DISGUISE_SHAPE);
            expect(CsrfTokenMask.reveal(changed)).not.toBe(token);
        }
    });

    test("the last character's four lowest bits are read by nothing: the sixteen characters that differ only there reveal the same token", () =>
    {
        const token = CsrfToken.generate();
        const disguise = CsrfTokenMask.disguise(token);

        for (const bitMask of [0b0001, 0b0010, 0b0100, 0b1000, 0b1111])
        {
            expect(CsrfTokenMask.reveal(withCharacterChanged(disguise, 85, bitMask))).toBe(token);
        }
    });

    test("the last character's two highest bits are read: a character that differs there reveals another token", () =>
    {
        const token = CsrfToken.generate();
        const disguise = CsrfTokenMask.disguise(token);

        for (const bitMask of [0b010000, 0b100000])
        {
            expect(CsrfTokenMask.reveal(withCharacterChanged(disguise, 85, bitMask))).not.toBe(token);
        }
    });

    test("the stored token sent as it is stored is no disguise, so only a disguise of it is ever read as the token", () =>
    {
        const token = CsrfToken.generate();

        expect(CsrfTokenMask.reveal(token)).toBeNull();
    });

    test.each([
        ["an empty string", () => ""],
        ["one character short", (disguise: string) => disguise.slice(0, 85)],
        ["one character over", (disguise: string) => `${disguise}A`],
        ["two disguises run together", (disguise: string) => `${disguise}${disguise}`],
        ["a '+', which plain base64 uses and base64url does not", (disguise: string) => `+${disguise.slice(1)}`],
        ["a '/', which plain base64 uses and base64url does not", (disguise: string) => `/${disguise.slice(1)}`],
        ["padding '='", (disguise: string) => `${disguise.slice(0, 84)}==`],
        ["a space at the start", (disguise: string) => ` ${disguise.slice(1)}`],
        ["a line break after it", (disguise: string) => `${disguise}\n`],
        ["a letter outside ASCII", (disguise: string) => `\u00E9${disguise.slice(1)}`],
        ["a full-width letter, which looks like an ASCII one", (disguise: string) => `\uFF21${disguise.slice(1)}`],
        ["a NUL", (disguise: string) => `\x00${disguise.slice(1)}`],
        ["a lone surrogate", (disguise: string) => `\uD800${disguise.slice(1)}`],
    ])("text that is not a disguise is no token: %s", (_label, buildCandidate) =>
    {
        const candidate = buildCandidate(CsrfTokenMask.disguise(CsrfToken.generate()));

        expect(CsrfTokenMask.reveal(candidate)).toBeNull();
    });
});

describe("Checking a candidate against the session's token", () =>
{
    SessionTestWiring.installIsolation();

    test("two disguises the session answered differ, reveal its one token, and each verifies", async () =>
    {
        const session = await sessionWithToken();
        const firstDisguise = session.csrfToken();
        const secondDisguise = session.csrfToken();

        expect(firstDisguise).not.toBe(secondDisguise);
        expect(CsrfTokenMask.reveal(firstDisguise)).toBe(CsrfTokenMask.reveal(secondDisguise));
        expect([session.verifyCsrfToken(firstDisguise), session.verifyCsrfToken(secondDisguise)]).toEqual([true, true]);
    });

    test("a disguise whose last character differs only in its unread bits verifies too: it is the same disguise", async () =>
    {
        const session = await sessionWithToken();
        const disguise = session.csrfToken();

        expect(session.verifyCsrfToken(withCharacterChanged(disguise, 85, 0b1111))).toBe(true);
    });

    test("a disguise with one character changed before the last is refused", async () =>
    {
        const session = await sessionWithToken();
        const disguise = session.csrfToken();

        for (const position of [0, 42, 43, 84])
        {
            expect([position, session.verifyCsrfToken(withCharacterChanged(disguise, position, 0b000001))]).toEqual([position, false]);
        }
    });

    test("a candidate that is not a well-formed disguise never reaches the constant-time comparison, and a well-formed one of another token does and is refused", async () =>
    {
        const session = await sessionWithToken();
        const disguise = session.csrfToken();
        const sessionToken = CsrfTokenMask.reveal(disguise) as string;
        const disguiseOfAnotherToken = CsrfTokenMask.disguise(CsrfToken.generate());
        const malformedCandidates: readonly unknown[] = [
            "",
            sessionToken,
            disguise.slice(0, 85),
            `${disguise}A`,
            `+${disguise.slice(1)}`,
            `\uD800${disguise.slice(1)}`,
            null,
            undefined,
            42,
            [disguise],
            new String(disguise),
        ];
        const verifyToken = spyOn(Hasher, "verifyToken");

        try
        {
            for (const candidate of malformedCandidates)
            {
                expect(session.verifyCsrfToken(candidate)).toBe(false);
            }

            expect(verifyToken).not.toHaveBeenCalled();
            expect(session.verifyCsrfToken(disguiseOfAnotherToken)).toBe(false);
            expect(verifyToken.mock.calls).toEqual([[CsrfTokenMask.reveal(disguiseOfAnotherToken) as string, Hasher.sha512(sessionToken)]]);
        }
        finally
        {
            verifyToken.mockRestore();
        }
    });
});
