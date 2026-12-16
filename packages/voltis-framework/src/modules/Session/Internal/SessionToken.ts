import { Hasher } from "#voltis/modules/Hashing/Hasher";
import type { SessionTokenHashing } from "#voltis/modules/Session/Types/SessionTokenHashing";

/**
 * A session's ID: 256 random bits, which only the cookie carries. The
 * store holds its SHA-512 hash, so a copy of the table hands no one a
 * session.
 */
export class SessionToken
{
    public static readonly displayName: string = "SessionToken";

    /** 32 bytes as unpadded base64url. */
    private static readonly ID_PATTERN: RegExp = /^[A-Za-z0-9_-]{43}$/u;

    /** A new ID, with the hash to store for it. */
    public static issue(): { readonly id: string; readonly hash: string }
    {
        const tokenPair = Hasher.generateToken();

        return { id: tokenPair.token, hash: tokenPair.hash };
    }

    /**
     * The hash a presented ID is looked up by. An ID that is not shaped like
     * one the server issues is refused before anything is hashed or queried.
     */
    public static hashOf(presentedId: string): SessionTokenHashing
    {
        if (SessionToken.ID_PATTERN.test(presentedId) === false)
        {
            return { outcome: "malformed" };
        }

        return { outcome: "hashed", hash: Hasher.sha512(presentedId) };
    }
}
