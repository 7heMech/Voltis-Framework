import { createHmac, hkdfSync, randomBytes as nodeRandomBytes, randomInt as nodeRandomInt, randomUUID, type KeyObject } from "node:crypto";

import { blake3 as nobleBlake3 } from "@noble/hashes/blake3.js";

import { config } from "@voltis/modules/Config/Helpers/config";
import { hasGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { InvalidEncodingError } from "@voltis/modules/Hashing/Errors/InvalidEncodingError";
import { UnsupportedAlgorithmError } from "@voltis/modules/Hashing/Errors/UnsupportedAlgorithmError";
import { CryptoUtilities } from "@voltis/modules/Hashing/Internal/CryptoUtilities";
import { SupportedAlgorithms } from "@voltis/modules/Hashing/Internal/SupportedAlgorithms";
import { DigestAlgorithm } from "@voltis/modules/Hashing/Types/DigestAlgorithm";
import { DigestEncoding } from "@voltis/modules/Hashing/Types/DigestEncoding";
import type { HasherOptions } from "@voltis/modules/Hashing/Types/HasherOptions";
import type { HmacOptions } from "@voltis/modules/Hashing/Types/HmacOptions";
import type { TokenPair } from "@voltis/modules/Hashing/Types/TokenPair";

/**
 * Static facade for general-purpose, fast, deterministic hashing —
 * the partner of `Hash` for non-password use cases.
 *
 *   - Content digesting (file integrity, ETags, content-addressed
 *     storage) via `digest` and the per-algorithm shorthands.
 *   - HMAC for webhook signing, API key verification, signed tokens.
 *   - Secure random for tokens, IDs, salts, CSRF values.
 *   - High-entropy token generation paired with timing-safe verify
 *     (a separate API from password hashing — applying Argon2id to a
 *     32-byte random token is wasted CPU because the entropy is
 *     already there).
 *
 * Stateless: every method is a pure function from inputs to output.
 * No global state, no DI required, no async init — calling
 * `Hasher.sha256(...)` from a module's top-level config load works
 * the same as calling it from inside a request handler.
 *
 * Backed by `Bun.CryptoHasher` (SHA family, BLAKE2b), `@noble/hashes`
 * (BLAKE3, until Bun ships it natively), and `node:crypto` (HMAC,
 * random APIs).
 */
export abstract class Hasher
{
    public static readonly displayName: string = "Hasher";

    // Tracks legacy algorithms that have already emitted their
    // one-shot warning this process. The Set lives at the class
    // level — re-importing this module from a different bundle gets
    // a fresh Set, which is harmless (worst case the user sees the
    // warning twice).
    private static readonly warnedLegacyAlgorithms: Set<DigestAlgorithm> = new Set();

    /**
     * Compute a digest with an explicitly-chosen algorithm. The
     * shorthand methods below (`sha256`, `sha512`, etc.) wrap this
     * with their algorithm fixed; use `digest` directly when the
     * algorithm comes from config or a generic dispatch path.
     */
    public static digest(input: string | Buffer | Uint8Array, options?: HasherOptions): string
    {
        const algorithm = options?.algorithm ?? DigestAlgorithm.Sha256;
        const encoding = this.requireEncoding(options?.encoding ?? DigestEncoding.Hex);

        if (SupportedAlgorithms.isDigestSupported(algorithm) === false)
        {
            throw new UnsupportedAlgorithmError(algorithm, SupportedAlgorithms.digestList() as readonly string[]);
        }

        this.maybeWarnLegacy(algorithm);

        if (algorithm === DigestAlgorithm.Blake3)
        {
            return this.encodeBlake3(input, encoding);
        }

        return this.bunHasherDigest(algorithm, input, encoding);
    }

    public static sha256(input: string | Buffer | Uint8Array, options?: { encoding?: DigestEncoding }): string
    {
        return this.digest(input, { algorithm: DigestAlgorithm.Sha256, encoding: options?.encoding ?? DigestEncoding.Hex });
    }

    public static sha384(input: string | Buffer | Uint8Array, options?: { encoding?: DigestEncoding }): string
    {
        return this.digest(input, { algorithm: DigestAlgorithm.Sha384, encoding: options?.encoding ?? DigestEncoding.Hex });
    }

    public static sha512(input: string | Buffer | Uint8Array, options?: { encoding?: DigestEncoding }): string
    {
        return this.digest(input, { algorithm: DigestAlgorithm.Sha512, encoding: options?.encoding ?? DigestEncoding.Hex });
    }

    /**
     * BLAKE2b. Defaults to the 256-bit variant; pass `{ bits: 512 }`
     * for the larger output. The bit size is a property of the
     * algorithm name in `Bun.CryptoHasher` (`blake2b256` vs
     * `blake2b512`), so the option here is just a more ergonomic
     * dispatch over the two underlying algorithm strings.
     */
    public static blake2b(input: string | Buffer | Uint8Array, options?: { encoding?: DigestEncoding; bits?: 256 | 512 }): string
    {
        const bits = options?.bits ?? 256;
        const algorithm = bits === 512 ? DigestAlgorithm.Blake2b512 : DigestAlgorithm.Blake2b256;
        return this.digest(input, { algorithm, encoding: options?.encoding ?? DigestEncoding.Hex });
    }

    public static blake3(input: string | Buffer | Uint8Array, options?: { encoding?: DigestEncoding }): string
    {
        return this.digest(input, { algorithm: DigestAlgorithm.Blake3, encoding: options?.encoding ?? DigestEncoding.Hex });
    }

    /**
     * MD5. Legacy — non-cryptographic uses only (file checksums,
     * ETags, cache keys against systems that mandate MD5). Logs a
     * one-shot warning per process unless
     * `hashing.legacyWarnings` is set to `false`.
     */
    public static md5(input: string | Buffer | Uint8Array, options?: { encoding?: DigestEncoding }): string
    {
        return this.digest(input, { algorithm: DigestAlgorithm.Md5, encoding: options?.encoding ?? DigestEncoding.Hex });
    }

    /**
     * SHA-1. Legacy — git compatibility, older HMAC-SHA1 protocols.
     * Same one-shot warning behaviour as `md5`.
     */
    public static sha1(input: string | Buffer | Uint8Array, options?: { encoding?: DigestEncoding }): string
    {
        return this.digest(input, { algorithm: DigestAlgorithm.Sha1, encoding: options?.encoding ?? DigestEncoding.Hex });
    }

    /**
     * HMAC. The key may arrive as a `string` (normalised to UTF-8
     * bytes), a `Buffer`, or a `KeyObject` (the typed alternative
     * returned by `generateHmacKey`). Output encoded as `hex` by
     * default; switch to `base64url` for transport-safe tokens.
     *
     * Default algorithm is **HMAC-SHA512**. The reasoning matches the
     * framework's other digest-algorithm choices (token hashing and
     * the pepper layer) and is operational, not security-driven:
     * SHA-512 is typically ~1.3–1.6× faster than SHA-256 on a 64-bit
     * runtime like Bun (it operates on 64-bit words natively), and
     * audit frameworks that mandate "largest available SHA-2"
     * satisfy cleanly under SHA-512. Both digests offer forgery
     * resistance well beyond any practical attack with a sensibly-
     * sized key — SHA-512 is **not** cryptographically stronger than
     * SHA-256 for HMAC. Pass `{ algorithm: DigestAlgorithm.Sha256 }`
     * explicitly when wire-compatibility with a peer that emits
     * HMAC-SHA256 (e.g. a webhook provider) requires it.
     */
    public static hmac(payload: string | Buffer, key: string | Buffer | KeyObject, options?: HmacOptions): string
    {
        const algorithm = options?.algorithm ?? DigestAlgorithm.Sha512;
        const encoding = this.requireEncoding(options?.encoding ?? DigestEncoding.Hex);

        if (SupportedAlgorithms.isHmacCompatible(algorithm) === false)
        {
            throw new UnsupportedAlgorithmError(algorithm, SupportedAlgorithms.hmacList() as readonly string[]);
        }

        this.maybeWarnLegacy(algorithm);

        const keyBuffer = CryptoUtilities.normaliseKey(key);
        const hmac = createHmac(algorithm, keyBuffer);
        hmac.update(payload);
        return hmac.digest(encoding);
    }

    /**
     * Timing-safe HMAC verification. The only sanctioned path for
     * comparing two MAC values — `===` against an HMAC digest is a
     * timing oracle and must never appear in framework or userland
     * code.
     *
     * Hex case-handling: hex MACs are case-insensitive by spec
     * (RFC 4648 §8 — "16 → 'F' or 'f'"), so the caller-supplied
     * `expected` is lower-cased before the byte-exact compare. This
     * eliminates a real-world footgun — webhook providers that emit
     * uppercase MACs, database columns that uppercase on read, and
     * manually-typed test fixtures all verify against the
     * `node:crypto`-emitted lowercase digest without the caller
     * having to remember to normalise.
     *
     * Normalisation is **only** applied to hex. base64 and base64url
     * alphabets are case-sensitive (an uppercase / lowercase variant
     * of the same MAC are different bytes), so those encodings stay
     * byte-exact — silently lower-casing them would accept invalid
     * inputs.
     *
     * Timing safety: `String.prototype.toLowerCase()` runs in time
     * proportional to `expected.length` only, with no content-
     * dependent branching — and it's applied to the caller-supplied
     * value, never to the secret-derived `computed`. The actual
     * comparison still goes through `CryptoUtilities.timingSafeEqual`,
     * which delegates to `crypto.timingSafeEqual`.
     */
    public static verifyHmac(payload: string | Buffer, key: string | Buffer | KeyObject, expected: string, options?: HmacOptions): boolean
    {
        const computed = this.hmac(payload, key, options);

        const encoding = options?.encoding ?? DigestEncoding.Hex;
        const normalisedExpected = encoding === DigestEncoding.Hex
            ? expected.toLowerCase()
            : expected;

        return CryptoUtilities.timingSafeEqual(
            Buffer.from(computed, "utf8"),
            Buffer.from(normalisedExpected, "utf8")
        );
    }

    /**
     * Cryptographically secure random bytes. Sole canonical entry
     * point for entropy across the framework — modules that need
     * randomness (validation, session IDs, CSRF, future Security
     * tokens) import from here rather than reaching for
     * `crypto.randomBytes` directly.
     *
     * Synchronous: `node:crypto.randomBytes(size)` blocks only if the
     * OS entropy pool is exhausted, which is not a realistic concern
     * on any modern system. The synchronous shape keeps the most
     * common use cases (token IDs, CSRF values, salts) ergonomic —
     * no `await` required at call sites that are otherwise sync.
     */
    public static randomBytes(bytes: number): Buffer
    {
        if (Number.isInteger(bytes) === false || bytes < 1)
        {
            throw new RangeError(`Hasher.randomBytes: 'bytes' must be a positive integer, got ${bytes}`);
        }

        return nodeRandomBytes(bytes);
    }

    /**
     * Random bytes encoded as a string. Defaults to `base64url` —
     * the right choice for tokens and IDs that may appear in URLs.
     */
    public static randomString(bytes: number, encoding: DigestEncoding = DigestEncoding.Base64Url): string
    {
        const buffer = this.randomBytes(bytes);
        return buffer.toString(this.requireEncoding(encoding));
    }

    public static randomUuid(): string
    {
        return randomUUID();
    }

    /**
     * Cryptographically secure random integer in the half-open
     * range `[min, max)`. Wraps `node:crypto.randomInt`. The
     * `node:crypto` constraints apply: both bounds must be
     * non-negative integers, the span must not exceed 2^48.
     */
    public static randomInt(min: number, max: number): number
    {
        if (Number.isInteger(min) === false || Number.isInteger(max) === false)
        {
            throw new RangeError(`Hasher.randomInt: both bounds must be integers (got min=${min}, max=${max})`);
        }
        if (min < 0 || max < 0)
        {
            throw new RangeError(`Hasher.randomInt: bounds must be non-negative (got min=${min}, max=${max})`);
        }
        if (min >= max)
        {
            throw new RangeError(`Hasher.randomInt: min must be strictly less than max (got min=${min}, max=${max})`);
        }

        return nodeRandomInt(min, max);
    }

    /**
     * Generate a high-entropy token paired with its SHA-512 hash.
     * Send `token` to the user (it is base64url-encoded and safe to
     * drop in a URL); store `hash` in your database.
     *
     * Deliberately uses a single fast digest — not Argon2id — because
     * the token's entropy is already cryptographic-grade and the
     * expensive password-hashing work factor would just burn CPU per
     * verification with no security gain. Verify via
     * `verifyToken(submittedToken, storedHash)`.
     *
     * Why SHA-512 (and not SHA-256): on a 64-bit runtime like Bun,
     * SHA-512 is typically ~1.3–1.6× faster than SHA-256 because it
     * operates on 64-bit words natively. It is also the choice some
     * compliance frameworks prefer when the SHA-2 family is mandated.
     *
     * **Important: SHA-512 is not cryptographically stronger than
     * SHA-256 for this use case.** Both digests offer preimage
     * resistance well beyond any practical attack (`2^256` and
     * `2^512` respectively, neither broken). The real ceiling on an
     * attacker who steals the hash column is the token's own 256-bit
     * entropy — not the digest function. The choice between the two
     * is operational (speed + audit optics), not security-driven, so
     * anyone reading this should not generalise "use SHA-512 because
     * it's more secure" to other places where the security analysis
     * actually differs.
     *
     * Default `bytes` of 32 produces a 256-bit token, which is more
     * than enough collision resistance for any realistic token table.
     */
    public static generateToken(options?: { bytes?: number }): TokenPair
    {
        const tokenBytes = options?.bytes ?? 32;
        const rawBytes = this.randomBytes(tokenBytes);
        const token = rawBytes.toString("base64url");
        const hash = this.sha512(token);

        return { token, hash };
    }

    /**
     * Timing-safe token verification — hashes the submitted token
     * with SHA-512 (matching `generateToken`) and compares against
     * the stored hash. Returns `false` (never throws) on tampered
     * tokens, wrong-length stored hashes, or any other failure mode.
     */
    public static verifyToken(submittedToken: string, storedHash: string): boolean
    {
        const computed = this.sha512(submittedToken);
        return CryptoUtilities.timingSafeEqual(
            Buffer.from(computed, "utf8"),
            Buffer.from(storedHash, "utf8")
        );
    }

    /**
     * Generate a typed HMAC key as a `KeyObject`. Preferable to a
     * raw `Buffer` for any code path that will outlive the immediate
     * call site — `KeyObject` carries `.type === 'secret'` and
     * cryptographic metadata, and is structured-clonable for transfer
     * across threads (Bun ≥ 1.2.11). Defaults to a 256-bit key —
     * generous for any HMAC-SHA2 use (HMAC's effective key size is
     * capped at the hash block size, which is 64 bytes / 512 bits
     * for SHA-256 and 128 bytes / 1024 bits for SHA-512, so a 256-bit
     * key sits comfortably under both caps with full effective
     * entropy).
     */
    public static async generateHmacKey(bits: 256 | 384 | 512 = 256): Promise<KeyObject>
    {
        return await CryptoUtilities.generateHmacKeyAsync(bits);
    }

    /**
     * HKDF (RFC 5869) — derive multiple cryptographically independent
     * keys from one root secret. Use this when you have a single
     * high-entropy root (e.g. APP_KEY) and need to produce separate
     * keys per purpose (encryption, session signing, CSRF tokens,
     * email verification, password reset) without those derived keys
     * being correlated to each other.
     *
     * **HKDF is not a password hashing function.** It assumes the
     * input keying material (`ikm`) is already high-entropy (random
     * bytes, an existing 256-bit secret). It does NOT stretch
     * low-entropy passwords — for those, use `Hash.make()`. The `info`
     * parameter is the "purpose" label: different `info` values
     * produce cryptographically independent outputs from the same
     * `ikm`. Same `ikm` + same `info` always yields the same bytes
     * (HKDF is deterministic), so derivation is repeatable across
     * processes without coordination.
     *
     * Backed by `node:crypto.hkdfSync` — synchronous because the work
     * is microseconds-fast (two HMAC operations for typical sizes);
     * async dispatch would dominate the actual computation. Stays
     * inside the `Hasher` family because the framework's canonical,
     * stateless crypto-primitive surface belongs here.
     *
     * @param ikm    Input keying material — typically the parsed
     *               APP_KEY or another high-entropy root secret.
     * @param info   Purpose / context bytes — distinguishes derived
     *               keys (e.g. `"voltis.encryption:default"`,
     *               `"voltis.encryption:purpose:email-verification"`).
     * @param length Desired output length in bytes (1..255*HashLen).
     * @param options.salt Optional salt. Defaults to an empty buffer
     *               (RFC 5869 allows empty salt; output is still
     *               distinct per `info`).
     * @param options.hash SHA-256 (default), SHA-384, or SHA-512.
     *               Restricted to the SHA-2 family because HKDF over
     *               MD5/SHA-1 is cryptographically suspect even when
     *               technically valid.
     *
     * @throws {RangeError} when `length` is out of bounds or `info` exceeds 1024 bytes.
     * @throws {UnsupportedAlgorithmError} when `options.hash` is not SHA-256/384/512.
     */
    public static hkdf(
        ikm: string | Buffer,
        info: string | Buffer,
        length: number,
        options?: { readonly salt?: string | Buffer; readonly hash?: DigestAlgorithm }
    ): Buffer
    {
        const hashAlgorithm = options?.hash ?? DigestAlgorithm.Sha256;
        const hashOutputLength = this.hkdfHashOutputLengthBytes(hashAlgorithm);

        if (hashOutputLength === undefined)
        {
            throw new UnsupportedAlgorithmError(
                hashAlgorithm,
                [DigestAlgorithm.Sha256, DigestAlgorithm.Sha384, DigestAlgorithm.Sha512]
            );
        }

        if (Number.isInteger(length) === false || length < 1)
        {
            throw new RangeError(`Hasher.hkdf: 'length' must be a positive integer, got ${length}`);
        }

        // RFC 5869 §2.3 cap: L <= 255 * HashLen
        const maxLength = 255 * hashOutputLength;
        if (length > maxLength)
        {
            throw new RangeError(
                `Hasher.hkdf: 'length' (${length}) exceeds RFC 5869 cap of ${maxLength} bytes for ${hashAlgorithm}`
            );
        }

        const ikmBytes = Buffer.isBuffer(ikm) ? ikm : Buffer.from(ikm, "utf8");
        const infoBytes = Buffer.isBuffer(info) ? info : Buffer.from(info, "utf8");

        // Size cap on `info` matches what `node:crypto.hkdfSync`
        // itself enforces — 1024 bytes. Throwing here, before
        // dispatching to node, gives a clearer error message that
        // names this method and bounds the worst-case work an
        // attacker-controlled value can trigger downstream.
        // Legitimate usage is short purpose strings; 1 KiB is
        // ample for any realistic `info` value.
        if (infoBytes.length > 1024)
        {
            throw new RangeError(`Hasher.hkdf: 'info' must be <= 1024 bytes (got ${infoBytes.length} bytes)`);
        }

        const saltBytes = options?.salt === undefined
            ? Buffer.alloc(0)
            : Buffer.isBuffer(options.salt) ? options.salt : Buffer.from(options.salt, "utf8");

        // hkdfSync returns an ArrayBuffer; wrap as Buffer for the public API.
        const derived = hkdfSync(hashAlgorithm, ikmBytes, saltBytes, infoBytes, length);
        return Buffer.from(derived);
    }

    // TODO: streaming digest. Designed as `stream(source, options)`
    // accepting a ReadableStream / async iterable, but the concrete
    // contract is deferred until the FileSystem module lands and
    // pins down the stream shape we'll see at the boundary. Track
    // the addition alongside that module.

    /**
     * Output sizes for the three HKDF-supported SHA-2 variants
     * (RFC 5869's HashLen). Returning `undefined` for any other
     * input doubles as the "is this a supported HKDF hash?" check
     * used by `hkdf()` — keeping the validation and the constant
     * lookup in the same place avoids drift between them.
     */
    private static hkdfHashOutputLengthBytes(algorithm: DigestAlgorithm): number | undefined
    {
        switch (algorithm)
        {
            case DigestAlgorithm.Sha256:
                return 32;
            case DigestAlgorithm.Sha384:
                return 48;
            case DigestAlgorithm.Sha512:
                return 64;
            default:
                return undefined;
        }
    }

    private static bunHasherDigest(
        algorithm: Exclude<DigestAlgorithm, typeof DigestAlgorithm.Blake3>,
        input: string | Buffer | Uint8Array,
        encoding: DigestEncoding
    ): string
    {
        // After excluding 'blake3' (which is routed through @noble/hashes),
        // every value of `DigestAlgorithm` is a member of Bun.CryptoHasher's
        // SupportedCryptoAlgorithms union. The cast bridges the two named
        // unions; the runtime check via SupportedAlgorithms in the public
        // entry guarantees the value is valid here.
        const hasher = new Bun.CryptoHasher(algorithm as "sha256" | "sha384" | "sha512" | "blake2b256" | "blake2b512" | "md5" | "sha1");
        hasher.update(input);
        return hasher.digest(encoding);
    }

    private static encodeBlake3(input: string | Buffer | Uint8Array, encoding: DigestEncoding): string
    {
        const inputBytes = typeof input === "string"
            ? new TextEncoder().encode(input)
            : input;
        const digestBytes = nobleBlake3(inputBytes);
        const buffer = Buffer.from(digestBytes);

        switch (encoding)
        {
            case DigestEncoding.Hex:
                return buffer.toString("hex");
            case DigestEncoding.Base64:
                return buffer.toString("base64");
            case DigestEncoding.Base64Url:
                return buffer.toString("base64url");
        }
    }

    private static requireEncoding(value: string): DigestEncoding
    {
        if (value === DigestEncoding.Hex || value === DigestEncoding.Base64 || value === DigestEncoding.Base64Url)
        {
            return value;
        }
        
        throw new InvalidEncodingError(value);
    }

    /**
     * Warns, once per process, the first time a legacy algorithm is
     * used, through `writeWarning()`. Suppressed when
     * `hashing.legacyWarnings` is `false` in config. If no config
     * tree is bound (as in a script that uses the Hasher without
     * booting the app), the read is skipped and the warning is
     * written regardless — a loud-by-default posture for a
     * deliberately discouraged API.
     *
     * Only that unbound case is skipped: when the config tree is
     * bound, any other throw from reading the setting is written as a
     * warning of its own, so a malformed value or a bug in the config
     * resolver is never absorbed.
     */
    private static maybeWarnLegacy(algorithm: DigestAlgorithm): void
    {
        if (SupportedAlgorithms.isLegacy(algorithm) === false)
        {
            return;
        }

        if (this.warnedLegacyAlgorithms.has(algorithm) === true)
        {
            return;
        }

        let warningsEnabled = true;
        if (config.isBound() === true)
        {
            try
            {
                warningsEnabled = config<boolean>("hashing.legacyWarnings", true);
            }
            catch (error)
            {
                // Defense-in-depth: the probe said the repository is
                // bound, but reading the value still threw. That's a
                // real bug somewhere (a malformed config tree, an
                // unbound dependency in the resolver chain, a helper
                // regression) — surface it rather than absorbing it
                // silently. Fall through to the loud-by-default value
                // so the legacy warning still fires for the caller,
                // but the operator gets a diagnostic on stderr.
                this.writeWarning(
                    "Reading 'hashing.legacyWarnings' threw unexpectedly, so the legacy-algorithm warning stays on. " +
                    "This indicates a config-resolver bug — please report it.",
                    { error }
                );
            }
        }
        // else: config not yet bound (legitimate pre-boot case) — fall
        // through with `warningsEnabled = true`.

        if (warningsEnabled === false)
        {
            return;
        }

        this.warnedLegacyAlgorithms.add(algorithm);
        this.writeWarning(
            `'${algorithm}' is a legacy digest algorithm and must not be used for ` +
            `security-sensitive purposes (passwords, tokens, signatures). Prefer SHA-256 or stronger. ` +
            `To suppress this warning, set 'hashing.legacyWarnings: false' in 'config/hashing.ts'.`
        );
    }

    /**
     * Writes a warning to the log, on the `Hashing` channel. With no
     * logger bound (a unit test, or a script that uses the Hasher
     * without booting the app), `log()` would throw, so the warning
     * goes to stderr instead.
     */
    private static writeWarning(message: string, context?: Readonly<Record<string, unknown>>): void
    {
        if (hasGlobalLogger())
        {
            log().channel("Hashing").warn(message, context);
            return;
        }

        // eslint-disable-next-line no-console -- with no logger bound, there is nothing else to write the warning through
        console.warn(`[voltis/hashing] ${message}`, ...(context === undefined ? [] : [context]));
    }
}
