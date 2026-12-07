import { CsrfToken } from "@voltis/modules/Session/Csrf/CsrfToken";
import { Hasher } from "@voltis/modules/Hashing/Hasher";

/**
 * Disguises a session's CSRF token for a response, and undoes the
 * disguise of a token a request sent back.
 *
 * A session keeps one token, but no response carries it as it is. Each
 * disguise is fresh random bytes followed by the token combined with
 * those bytes (XOR), so the same token reads as different text in every
 * response. A compressed page gets slightly smaller when text in it
 * repeats, which lets someone who can add text to a page and measure
 * its size work a repeated secret out one character at a time. A token
 * that never repeats gives that nothing to measure.
 *
 * The disguise hides nothing from whoever holds it: anyone can undo it.
 * It only stops two responses from carrying the same text.
 */
export class CsrfTokenMask
{
    public static readonly displayName: string = "CsrfTokenMask";

    /** The random bytes and the combined token, 64 bytes in all, as unpadded base64url. */
    private static readonly DISGUISE_PATTERN: RegExp = /^[A-Za-z0-9_-]{86}$/u;

    /** A new disguise of `token`, which must be one `CsrfToken.isWellFormed()` accepts. */
    public static disguise(token: string): string
    {
        const tokenBytes = Buffer.from(token, "base64url");
        const randomBytes = Hasher.randomBytes(CsrfToken.BYTE_LENGTH);

        return Buffer.concat([randomBytes, CsrfTokenMask.combine(tokenBytes, randomBytes)]).toString("base64url");
    }

    /**
     * The token `candidate` is a disguise of, or `null` when `candidate` is
     * not shaped like a disguise. The token it answers is whatever the
     * candidate's bytes combine to: the caller compares it with the
     * session's own.
     */
    public static reveal(candidate: string): string | null
    {
        if (CsrfTokenMask.DISGUISE_PATTERN.test(candidate) === false)
        {
            return null;
        }

        const disguiseBytes = Buffer.from(candidate, "base64url");
        const randomBytes = disguiseBytes.subarray(0, CsrfToken.BYTE_LENGTH);
        const combinedBytes = disguiseBytes.subarray(CsrfToken.BYTE_LENGTH);

        return CsrfTokenMask.combine(combinedBytes, randomBytes).toString("base64url");
    }

    /** Each byte of `bytes` XORed with the byte of `randomBytes` at the same place. Both are 32 bytes. */
    private static combine(bytes: Uint8Array, randomBytes: Uint8Array): Buffer
    {
        const combined = Buffer.alloc(CsrfToken.BYTE_LENGTH);

        for (let index = 0; index < CsrfToken.BYTE_LENGTH; index++)
        {
            combined[index] = (bytes[index] ?? 0) ^ (randomBytes[index] ?? 0);
        }

        return combined;
    }
}
