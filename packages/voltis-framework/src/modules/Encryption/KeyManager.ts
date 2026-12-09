import { log } from "@voltis/modules/Logging/Helpers/log";
import { hasGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { Hasher } from "@voltis/modules/Hashing/Hasher";
import { InvalidKeyFormatError } from "@voltis/modules/Encryption/Errors/InvalidKeyFormatError";
import { KeyNotFoundError } from "@voltis/modules/Encryption/Errors/KeyNotFoundError";
import { Base64Padding } from "@voltis/modules/Encryption/Internal/Base64Padding";
import { DerivedKeyCache } from "@voltis/modules/Encryption/Internal/DerivedKeyCache";
import { KeyFingerprint } from "@voltis/modules/Encryption/Internal/KeyFingerprint";
import { DigestAlgorithm } from "@voltis/modules/Hashing/Types/DigestAlgorithm";
import { KeyUsage } from "@voltis/modules/Encryption/Types/KeyUsage";
import type { KeyMaterial } from "@voltis/modules/Encryption/Types/KeyMaterial";

/**
 * Owns the lifecycle of every root key the Encryption module knows
 * about — the current APP_KEY plus any APP_PREVIOUS_KEYS — and the
 * derived per-purpose keys produced from them via HKDF.
 *
 * Three responsibilities, each tightly bounded:
 *
 *   1. **Root-key parsing**. Static factories accept the raw
 *      `"base64:..."` strings as they arrive from config / env,
 *      validate the prefix and length, and produce typed
 *      `KeyMaterial` records carrying the decoded bytes and the
 *      kid fingerprint.
 *   2. **Per-purpose key derivation**. Every concrete encryption
 *      key handed to a driver is HKDF-derived from a root APP_KEY
 *      with a purpose-specific `info` string. The APP_KEY never
 *      touches a cipher directly — defense in depth. Different
 *      purposes produce cryptographically independent keys.
 *   3. **Kid-based key lookup**. On decrypt, the payload's kid
 *      identifies which root key produced it; the manager scans
 *      current + previous keys, picks the match, and derives the
 *      corresponding per-purpose key.
 *
 * Derived keys are cached in a small bounded LRU keyed by
 * `(kid, purpose, length)`. HKDF is microseconds-fast so the cache
 * is an ergonomic optimisation rather than a hot-path necessity;
 * the bound protects against pathological "every-message-uses-a-
 * new-purpose-string" abuse.
 *
 * **HKDF info-string namespace**: derivation is keyed on both the
 * key *usage* and the purpose, so the same root key + purpose yields
 * independent keys per primitive (see `KeyUsage`). Encryption uses the
 * `"voltis.encryption:*"` namespace, signing the `"voltis.signing:*"`
 * one. Within each, the default (no-purpose) derivation is
 * `"<namespace>:default"` and user purposes are
 * `"<namespace>:purpose:<value>"`. The `purpose:` infix means a user
 * calling `forPurpose("default")` does NOT collide with the
 * default-purpose derivation, and the usage namespaces mean an
 * encryption key and a signing key never coincide even at the same
 * purpose and length.
 */
export class KeyManager
{
    public static readonly displayName: string = "KeyManager";

    private static readonly APP_KEY_PREFIX: string = "base64:";
    private static readonly EXPECTED_KEY_LENGTH_BYTES: number = 32;
    private static readonly DERIVED_KEY_CACHE_CAPACITY: number = 256;

    // Wire-format constants — changeable, but only via a v2 migration.
    //
    // These strings are the HKDF `info` values mixed into every
    // per-purpose key derivation. They define the byte-for-byte identity
    // of every cipher and signing key in the system, so changing any of
    // them as an in-place edit silently produces different derived keys:
    // every previously-encrypted payload would then throw
    // `TamperedPayloadError` on decrypt — and every previously-signed
    // token would fail verification — with no clue why.
    //
    // The `voltis.encryption:*` and `voltis.signing:*` namespaces are
    // **deliberately distinct** so that the same root key + purpose
    // derive cryptographically independent keys per usage (see
    // `KeyUsage`): a 32-byte AES-256-GCM key and a 32-byte HMAC-SHA256
    // signing key are never byte-identical, even though HKDF-Expand
    // would otherwise truncate the same stream to the same bytes. This
    // is a key-separation requirement, not an aesthetic choice.
    //
    // To change any of them safely:
    //   1. Bump `EnvelopeFields.PAYLOAD_VERSION` (currently 1) to 2.
    //   2. Add `2` to `EnvelopeFields.SUPPORTED_VERSIONS` (alongside 1).
    //   3. Keep the v1 strings here for the v1 decode path; introduce
    //      the new v2 strings under separate constants used only by
    //      the v2 encode + decode paths.
    //   4. Old payloads keep decoding under v1 forever; new payloads
    //      encode under v2 with the new derivation.
    //
    // This is the standard pattern for any wire-format change — the
    // PAYLOAD_VERSION machinery exists precisely so changes like this
    // ship additively instead of breaking history.
    private static readonly ENCRYPTION_DEFAULT_PURPOSE_INFO: string = "voltis.encryption:default";
    private static readonly ENCRYPTION_USER_PURPOSE_INFO_PREFIX: string = "voltis.encryption:purpose:";
    private static readonly SIGNING_DEFAULT_PURPOSE_INFO: string = "voltis.signing:default";
    private static readonly SIGNING_USER_PURPOSE_INFO_PREFIX: string = "voltis.signing:purpose:";

    private readonly currentKey: KeyMaterial;
    private readonly keysByKid: ReadonlyMap<string, KeyMaterial>;
    private readonly derivedKeyCache: DerivedKeyCache;

    public constructor(currentKey: KeyMaterial, previousKeys: readonly KeyMaterial[])
    {
        this.currentKey = currentKey;

        const keysByKid = new Map<string, KeyMaterial>();
        keysByKid.set(currentKey.kid, currentKey);
        for (const previous of previousKeys)
        {
            // Defensive: should already be deduped by parsePreviousKeysList
            // and the framework module's filter, but a duplicate at this
            // layer would silently shadow the wrong key. Skip duplicates
            // here rather than throwing — by the time we reach the
            // constructor, the warn has already been emitted upstream.
            if (keysByKid.has(previous.kid) === false)
            {
                keysByKid.set(previous.kid, previous);
            }
        }
        
        this.keysByKid = keysByKid;

        this.derivedKeyCache = new DerivedKeyCache(KeyManager.DERIVED_KEY_CACHE_CAPACITY);
    }

    /**
     * Kid of the currently-active root key. Used by
     * `Lockbox.usesCurrentKey(token)` to detect payloads encrypted
     * under a rotated-out key.
     */
    public currentKid(): string
    {
        return this.currentKey.kid;
    }

    /**
     * Derive a per-purpose key from the current root APP_KEY.
     * Returns both the derived bytes and the kid of the root key
     * used — the latter is what gets embedded in the payload
     * envelope or signed token.
     *
     * `usage` selects the HKDF namespace (`KeyUsage.Encryption` vs
     * `KeyUsage.Signing`) so an encryption key and a signing key are
     * cryptographically independent even at the same purpose and
     * length. `purpose === null` selects the default-purpose info
     * string; any string value goes through the `purpose:`-prefixed
     * namespace so user-chosen names cannot collide with the default.
     */
    public deriveCurrent(usage: KeyUsage, purpose: string | null, length: number): { kid: string; derivedKey: Buffer }
    {
        const derivedKey = this.deriveForRootKey(this.currentKey, usage, purpose, length);

        return {
            kid:        this.currentKey.kid,
            derivedKey,
        };
    }

    /**
     * Derive a per-purpose key from the root APP_KEY identified by
     * the given kid (current or any APP_PREVIOUS_KEYS entry).
     *
     * `usage` selects the HKDF namespace exactly as in
     * `deriveCurrent` — the verifying / decrypting caller must pass
     * the same usage the producing call used, or the recomputed key
     * will not match.
     *
     * Throws `KeyNotFoundError` if no known root key matches. The
     * payload's auth tag (or the signed token's MAC) will catch a
     * wrong-but-collision kid match downstream (surfacing as
     * `TamperedPayloadError` / `InvalidSignatureError`), so the
     * "found" path here is best-effort lookup — not authentication.
     */
    public deriveByKid(
        kid: string,
        usage: KeyUsage,
        purpose: string | null,
        length: number
    ): { derivedKey: Buffer; wasRotated: boolean }
    {
        const root = this.keysByKid.get(kid);
        if (root === undefined)
        {
            throw new KeyNotFoundError(kid);
        }

        const derivedKey = this.deriveForRootKey(root, usage, purpose, length);
        const wasRotated = root.kid !== this.currentKey.kid;

        return { derivedKey, wasRotated };
    }

    /**
     * Parse `APP_KEY` from its raw `"base64:..."` form. Strips the
     * mandatory prefix, decodes the base64 portion, validates the
     * decoded length is exactly 32 bytes, and computes the kid.
     *
     * Throws `InvalidKeyFormatError` with a stable `reason` string
     * for each distinct failure mode. Never logs the offending key
     * value — that would surface secret material to any handler
     * that prints the error.
     */
    public static parseAppKey(raw: string): KeyMaterial
    {
        if (typeof raw !== "string" || raw.length === 0)
        {
            throw new InvalidKeyFormatError("key value is empty");
        }

        if (raw.startsWith(this.APP_KEY_PREFIX) === false)
        {
            throw new InvalidKeyFormatError(`missing '${this.APP_KEY_PREFIX}' prefix`);
        }

        const base64Portion = raw.slice(this.APP_KEY_PREFIX.length);
        if (base64Portion.length === 0)
        {
            throw new InvalidKeyFormatError("base64 portion is empty");
        }

        // Explicit canonicalisation: accept both the standard base64
        // alphabet (`+/`) and the URL-safe base64url alphabet (`-_`),
        // normalising the latter into the former before any further
        // processing. Several key-generation tools default to
        // base64url output (modern JOSE/JWT-influenced libraries,
        // Bun's `.toString('base64url')`), and the resulting bytes
        // are cryptographically identical to a standard-base64
        // encoding of the same key — the alphabet choice is purely
        // transport-encoding, not key identity. The framework's
        // internal model is byte-driven throughout (kid is a SHA-256
        // over the decoded bytes; HKDF derives from the bytes; the
        // raw string is never echoed, stored separately, or
        // compared), so accepting both alphabets and canonicalising
        // here costs nothing and removes a user-facing footgun.
        //
        // Standard base64 (with `+` and `/`) remains the
        // **canonical** form — that's what `.env.example`, docs
        // examples, and the recommended generation commands all
        // produce. Base64url is accepted as input but is not the
        // form the framework promotes.
        //
        // The round-trip check below runs against this normalised
        // form, so genuine garbage (characters in neither alphabet,
        // truncated padding, etc.) is still caught with the
        // "contains illegal characters" reason — only the alphabet
        // gap is filled here.
        const normalisedBase64Portion = base64Portion.replace(/-/g, "+").replace(/_/g, "/");

        let decoded: Buffer;
        try
        {
            decoded = Buffer.from(normalisedBase64Portion, "base64");
        }
        catch (cause)
        {
            throw new InvalidKeyFormatError("base64 portion could not be decoded", { cause });
        }

        // Buffer.from is lenient — round-trip check catches garbage
        // that decodes to something but isn't real base64. Compares
        // against the **normalised** form so legitimate base64url
        // input doesn't get rejected here; the trailing-`=`-strip
        // on both sides absorbs padding variations from either
        // alphabet's encoder.
        if (Base64Padding.stripFrom(decoded.toString("base64")) !== Base64Padding.stripFrom(normalisedBase64Portion))
        {
            throw new InvalidKeyFormatError("base64 portion contains illegal characters");
        }

        if (decoded.length !== this.EXPECTED_KEY_LENGTH_BYTES)
        {
            throw new InvalidKeyFormatError(
                `decoded key must be exactly ${this.EXPECTED_KEY_LENGTH_BYTES} bytes (got ${decoded.length})`
            );
        }

        return {
            kid: KeyFingerprint.compute(decoded),
            ikm: decoded,
            raw,
        };
    }

    /**
     * Parse `APP_PREVIOUS_KEYS` — a comma-separated list of
     * `"base64:..."` entries — into typed `KeyMaterial` records.
     * Trims whitespace, skips empty entries (so trailing commas
     * are tolerated), and deduplicates by computed kid.
     *
     * An empty or whitespace-only input returns `[]`.
     *
     * Each malformed entry throws — better to fail loud at boot
     * than to silently drop one rotated key and discover later
     * that some payloads can't decrypt. The error message names
     * the entry index so the operator can spot which comma to
     * inspect.
     */
    public static parsePreviousKeysList(raw: string): readonly KeyMaterial[]
    {
        if (typeof raw !== "string" || raw.trim().length === 0)
        {
            return [];
        }

        const entries = raw.split(",");
        const parsed: KeyMaterial[] = [];
        const seenKids = new Set<string>();

        for (let index = 0; index < entries.length; index = index + 1)
        {
            const trimmed = entries[index]!.trim();
            if (trimmed.length === 0)
            {
                continue;
            }

            let material: KeyMaterial;
            try
            {
                material = this.parseAppKey(trimmed);
            }
            catch (cause)
            {
                if (cause instanceof InvalidKeyFormatError)
                {
                    throw new InvalidKeyFormatError(
                        `APP_PREVIOUS_KEYS entry #${index + 1} is malformed: ${cause.reason}`,
                        { cause }
                    );
                }

                throw cause;
            }

            if (seenKids.has(material.kid) === true)
            {
                // The duplicate-kid warn is the ONLY operator-
                // facing signal that their APP_PREVIOUS_KEYS list
                // contains a duplicate entry — the dedup itself
                // happens silently below. Losing the warn would
                // hide a real config mistake from the operator.
                //
                // In production this method is called from
                // `EncryptionFrameworkModule.register()`, which
                // runs after `LoggingFrameworkModule.register()`
                // in the framework boot order — so the global
                // logger is bound by the time we reach this line.
                // Tests that exercise this method bind a logger
                // via `installCapturingLogger()` before calling.
                //
                // The `hasGlobalLogger()` guard makes that
                // dependency explicit instead of implicit. If the
                // guard ever fires `false`, that is a real
                // framework bug — either the module boot order
                // has been rearranged so Encryption runs before
                // Logging, or a test reached this code path
                // without binding a logger. Either way, silently
                // dropping the warn would hide both the framework
                // bug AND the operator's duplicate-kid config
                // mistake. Throw with a domain-specific message
                // naming the actual problem so the failure is
                // immediately diagnosable, rather than letting
                // `log()` throw its generic "called before
                // bootstrap" string.
                if (hasGlobalLogger() === false)
                {
                    throw new Error(
                        "KeyManager.parsePreviousKeysList: cannot emit duplicate-kid advisory — " +
                        "no global logger is bound. This is a framework-level bug: " +
                        "LoggingFrameworkModule must register before EncryptionFrameworkModule. " +
                        "If you are calling this method from a test, bind a logger via " +
                        "installCapturingLogger() (or the equivalent test helper) before invoking it."
                    );
                }

                log().channel("Encryption").warn(
                    `APP_PREVIOUS_KEYS contains duplicate entry for kid '${material.kid}' (entry #${index + 1}); ignoring the duplicate.`
                );

                continue;
            }

            seenKids.add(material.kid);
            parsed.push(material);
        }

        return parsed;
    }

    private deriveForRootKey(root: KeyMaterial, usage: KeyUsage, purpose: string | null, length: number): Buffer
    {
        const cacheKey = this.buildCacheKey(root.kid, usage, purpose, length);
        const cached = this.derivedKeyCache.get(cacheKey);
        if (cached !== undefined)
        {
            return cached;
        }

        const info = this.buildInfoString(usage, purpose);
        const derived = Hasher.hkdf(root.ikm, info, length, { hash: DigestAlgorithm.Sha256 });
        this.derivedKeyCache.set(cacheKey, derived);
        return derived;
    }

    private buildInfoString(usage: KeyUsage, purpose: string | null): string
    {
        // Two frozen namespaces, one per usage. The encryption strings
        // are wire-format frozen (existing payloads depend on them); the
        // signing strings were introduced with the vs1 scheme. Kept as
        // explicit literals rather than constructed from a shared
        // namespace + suffix so each byte-identity-defining value reads
        // verbatim at its point of use.
        if (usage === KeyUsage.Signing)
        {
            if (purpose === null)
            {
                return KeyManager.SIGNING_DEFAULT_PURPOSE_INFO;
            }

            return `${KeyManager.SIGNING_USER_PURPOSE_INFO_PREFIX}${purpose}`;
        }

        if (purpose === null)
        {
            return KeyManager.ENCRYPTION_DEFAULT_PURPOSE_INFO;
        }

        return `${KeyManager.ENCRYPTION_USER_PURPOSE_INFO_PREFIX}${purpose}`;
    }

    private buildCacheKey(kid: string, usage: KeyUsage, purpose: string | null, length: number): string
    {
        // The purpose segment carries a framework-controlled
        // discriminant prefix so `null` and `""` produce strictly
        // distinct cache entries: `null` → "n:", any string →
        // "p:<string>". Without this prefix both would serialise
        // to the empty string and a `forPurpose("").encrypt(...)`
        // followed by a default-purpose `encrypt(...)` (or vice
        // versa, in either order) would hit a cache collision and
        // return the wrong derived key — the encrypt would use one
        // purpose's bytes while the envelope claims the other, and
        // any decrypt outside the producing process's warm cache
        // (a different process, or the same process after LRU
        // eviction) would fail authentication with
        // `TamperedPayloadError`.
        //
        // `buildInfoString` already distinguishes the two cases at
        // the HKDF layer ("voltis.encryption:default" vs
        // "voltis.encryption:purpose:") and produces
        // cryptographically independent outputs. The cache key
        // contract must agree — if it doesn't, the cache silently
        // returns bytes that disagree with what the next cache-miss
        // recomputation would produce.
        //
        // The "n"/"p" discriminant characters are hardcoded and
        // never derived from the purpose string, so no caller-
        // supplied purpose value can produce a cache key that
        // collides with the default-purpose marker (e.g. a caller
        // passing `forPurpose(":")` produces "p::" — distinct from
        // the null marker "n:").
        //
        // The `usage` segment carries the same contract for the
        // encryption-vs-signing split. `buildInfoString` derives those
        // under distinct namespaces, and signing keys are the SAME
        // length (32) as the AES-256-GCM key under the SAME purpose —
        // so without `usage` in the key, `kid|p:voltis.http.cookie|32`
        // would be one cache slot shared by the cookie's encryption and
        // signing keys, and the LRU would hand back whichever was
        // computed first. The usage value is a fixed framework token,
        // never caller-supplied, so it cannot collide with a purpose.
        const purposeSegment = purpose === null ? "n:" : `p:${purpose}`;
        return `${kid}|${usage}|${purposeSegment}|${length}`;
    }
}
