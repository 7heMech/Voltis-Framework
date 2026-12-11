import { Hasher } from "#voltis/modules/Hashing/Hasher";

/**
 * A session's CSRF token as the session stores it: 256 random bits,
 * written as unpadded base64url. A page is never sent this value itself,
 * only a disguise of it (`CsrfTokenMask`).
 */
export class CsrfToken
{
    public static readonly displayName: string = "CsrfToken";

    /** 256 bits, as a session's ID has. */
    public static readonly BYTE_LENGTH: number = 32;

    /** 32 bytes as unpadded base64url. */
    private static readonly TOKEN_PATTERN: RegExp = /^[A-Za-z0-9_-]{43}$/u;

    public static generate(): string
    {
        return Hasher.randomString(CsrfToken.BYTE_LENGTH);
    }

    /**
     * Whether `value` is text this class could have made: 43 characters
     * of unpadded base64url that decode to 32 bytes and encode back to
     * the same text. Text whose last character carries bits no made token
     * has passes the pattern alone, yet no disguise of it can ever verify,
     * so it is refused here and the session is given a token of its own.
     * A stored session comes from outside the process, so what it holds
     * under the token's key is checked before it is used as one.
     */
    public static isWellFormed(value: unknown): value is string
    {
        return typeof value === "string"
            && CsrfToken.TOKEN_PATTERN.test(value)
            && Buffer.from(value, "base64url").toString("base64url") === value;
    }
}
