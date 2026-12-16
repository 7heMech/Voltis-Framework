import { Hasher } from "#voltis/modules/Hashing/Hasher";
import type { TokenPair } from "#voltis/modules/Hashing/Types/TokenPair";

/**
 * The shape of the token a mailed link carries: how one is made, and
 * how a candidate from a request is judged before any query is run with
 * it.
 *
 * A token is 32 secure random bytes, written as 43 base64url
 * characters. Only its hash is stored: the token itself exists in the
 * email and in the address its link opens, and nowhere else.
 */
export class AuthLinkTokenFormat
{
    public static readonly displayName: string = "AuthLinkTokenFormat";

    private static readonly TOKEN_BYTES: number = 32;

    /** 32 bytes as base64url with no padding: exactly 43 characters. */
    private static readonly TOKEN_PATTERN: RegExp = /^[A-Za-z0-9_-]{43}$/u;

    /** A new token with the hash it is stored as. */
    public static generate(): TokenPair
    {
        return Hasher.generateToken({ bytes: AuthLinkTokenFormat.TOKEN_BYTES });
    }

    /**
     * The hash a candidate token would be stored as, or `null` when the
     * candidate cannot be a token: a value that is not text, or text of
     * another length or with another character in it. No query is run
     * for such a candidate.
     */
    public static hashOfCandidate(candidate: unknown): string | null
    {
        if (typeof candidate !== "string" || AuthLinkTokenFormat.TOKEN_PATTERN.test(candidate) === false)
        {
            return null;
        }

        return Hasher.sha512(candidate);
    }
}
