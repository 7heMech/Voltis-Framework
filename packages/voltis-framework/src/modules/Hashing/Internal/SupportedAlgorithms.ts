import { DigestAlgorithm } from "@voltis/modules/Hashing/Types/DigestAlgorithm";

/**
 * Central authority for "is this digest algorithm name supported,
 * and in which context?" — used at every boundary where untyped
 * strings (typically from config or env) meet the typed `Hasher` API.
 *
 * Three sets are maintained explicitly rather than derived from
 * `node:crypto.getHashes()`:
 *
 *   1. `digestSet`            — every algorithm exposed by `Hasher.digest`
 *                               and the shorthand methods. Includes BLAKE3,
 *                               which is virtual (routed through
 *                               `@noble/hashes`, not `node:crypto`).
 *   2. `hmacCompatibleSet`    — algorithms accepted by `Hasher.hmac` and
 *                               `Hasher.verifyHmac`. Restricted to the
 *                               SHA family + MD5/SHA1 (legacy) because
 *                               `node:crypto.createHmac` only supports
 *                               those; BLAKE2/3 have their own keyed
 *                               modes that aren't classical HMAC and
 *                               shouldn't share the surface.
 *   3. `legacySet`            — algorithms that trigger the one-shot
 *                               console warning (subject to the
 *                               `hashing.legacyWarnings` config flag).
 */
export class SupportedAlgorithms
{
    public static readonly displayName: string = "SupportedAlgorithms";

    private static readonly digestSet: ReadonlySet<DigestAlgorithm> = new Set(
        Object.values(DigestAlgorithm)
    );

    private static readonly hmacCompatibleSet: ReadonlySet<DigestAlgorithm> = new Set<DigestAlgorithm>([
        DigestAlgorithm.Sha256,
        DigestAlgorithm.Sha384,
        DigestAlgorithm.Sha512,
        DigestAlgorithm.Md5,
        DigestAlgorithm.Sha1,
    ]);

    private static readonly legacySet: ReadonlySet<DigestAlgorithm> = new Set<DigestAlgorithm>([
        DigestAlgorithm.Md5,
        DigestAlgorithm.Sha1,
    ]);

    /**
     * Type guard: narrows an untyped `string` to `DigestAlgorithm`
     * when supported. Use at every API boundary where a config or
     * argument value originates as a plain string.
     */
    public static isDigestSupported(name: string): name is DigestAlgorithm
    {
        return this.digestSet.has(name as DigestAlgorithm);
    }

    /**
     * Type guard for HMAC algorithm names. Stricter than
     * `isDigestSupported` — BLAKE2/3 do not compose with `node:crypto.createHmac`.
     */
    public static isHmacCompatible(name: string): name is DigestAlgorithm
    {
        return this.hmacCompatibleSet.has(name as DigestAlgorithm);
    }

    /**
     * Whether the algorithm is legacy and should trigger a warning
     * the first time it is used per process (subject to the
     * `hashing.legacyWarnings` config flag).
     */
    public static isLegacy(name: DigestAlgorithm): boolean
    {
        return this.legacySet.has(name);
    }

    /**
     * Sorted list of all supported digest algorithms — used in
     * `UnsupportedAlgorithmError` messages so the caller sees the
     * full menu when they reach for something we don't expose.
     */
    public static digestList(): readonly DigestAlgorithm[]
    {
        return Array.from(this.digestSet).sort();
    }

    /**
     * Sorted list of HMAC-compatible algorithms — used in
     * `UnsupportedAlgorithmError` messages produced by
     * `Hasher.hmac` / `Hasher.verifyHmac`.
     */
    public static hmacList(): readonly DigestAlgorithm[]
    {
        return Array.from(this.hmacCompatibleSet).sort();
    }
}
