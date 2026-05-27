import { timingSafeEqual as nodeTimingSafeEqual } from "node:crypto";

/**
 * Centralised constant-time-equality surface for the Encryption
 * module. Mirrors `Hashing/Internal/CryptoUtilities.timingSafeEqual`
 * — wraps `node:crypto.timingSafeEqual` to absorb length mismatch
 * into a plain `false` return instead of letting it throw.
 *
 * Lives in its own file (rather than re-imported from Hashing) so the
 * Encryption module's authentication paths have a single, named
 * import that signals "this comparison is timing-safe and must
 * remain so". Code review can flag any `===` against a MAC by
 * looking for the absence of this import.
 *
 * The length check is *not* a timing leak: an attacker controlling
 * the candidate input already knows its length (they supplied it),
 * so the early return on length mismatch reveals nothing they
 * didn't already know.
 */
export class ConstantTime
{
    public static readonly displayName: string = "ConstantTime";

    public static equal(left: Buffer, right: Buffer): boolean
    {
        if (left.length !== right.length)
        {
            return false;
        }

        return nodeTimingSafeEqual(left, right);
    }
}
