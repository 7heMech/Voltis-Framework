import {
    generateKey,
    pbkdf2,
    randomBytes,
    scrypt,
    timingSafeEqual as nodeTimingSafeEqual,
    type KeyObject,
    type ScryptOptions,
} from "node:crypto";
import { promisify } from "node:util";

// Module-private promisified handles. Created once at module load —
// the cost of a `promisify(...)` call is negligible but doing it
// once keeps the public methods on `CryptoUtilities` clean and
// keeps the underlying node:crypto references co-located at the
// top of the file with the imports.
//
// Type assertions on `scrypt` and `pbkdf2`: `node:crypto` exports
// each function with multiple overloads (with/without options for
// scrypt, with/without digest for pbkdf2), and `util.promisify`
// picks the *shorter* overload at the type level, hiding the
// parameters we actually need. The assertions bridge that
// overload-resolution quirk; the runtime behaviour is unaffected
// — the underlying callback API accepts the full parameter list
// either way.
const randomBytesAsync = promisify(randomBytes);
const scryptAsync = promisify(scrypt) as (
    password: Buffer | string,
    salt: Buffer | string,
    keyLength: number,
    options: ScryptOptions
) => Promise<Buffer>;
const pbkdf2Async = promisify(pbkdf2) as (
    password: Buffer | string,
    salt: Buffer | string,
    iterations: number,
    keyLength: number,
    digest: string
) => Promise<Buffer>;
const generateKeyAsync = promisify(generateKey);

/**
 * Internal grab-bag of cryptographic primitives the drivers and Hasher
 * lean on. Lives under `Internal/` because none of these are part of
 * the public API — userland never imports `CryptoUtilities` directly.
 *
 * Three concerns are bundled here rather than split across three
 * files, because the per-concern surface is tiny and splitting would
 * just create indirection without payoff:
 *
 *   1. Promisified `node:crypto` callback APIs — `randomBytes`,
 *      `scrypt`, `pbkdf2`, `generateKey` are all callback-flavoured in
 *      Node and we want Promise returns at the driver layer.
 *   2. Key normalisation — every key that arrives as a `string` is
 *      coerced to a `Buffer` of its UTF-8 bytes at the boundary, so
 *      `createHmac` / `scrypt` etc. never see ambient string encoding.
 *   3. Timing-safe equality — wrapped to absorb length-mismatch into
 *      `false` instead of letting `crypto.timingSafeEqual` throw.
 *
 * Everything is `static` because the class holds no state — it is the
 * Voltis "stateless utility class with static methods" convention,
 * matching the project's class-first rule for feature folders.
 */
export class CryptoUtilities
{
    public static readonly displayName: string = "CryptoUtilities";

    /**
     * Async wrapper around `crypto.randomBytes`. The sync form is also
     * available on `node:crypto` but we route everything through this
     * promisified version so the calling driver code stays consistent
     * and uniformly awaitable.
     */
    public static async randomBytesAsync(size: number): Promise<Buffer>
    {
        return await randomBytesAsync(size);
    }

    /**
     * Async wrapper around `crypto.scrypt`. The native callback form
     * has six positional arguments; the promisified version returns a
     * `Buffer` of the derived key.
     */
    public static async scryptAsync(
        password: Buffer,
        salt: Buffer,
        keyLength: number,
        options: ScryptOptions
    ): Promise<Buffer>
    {
        const derived = await scryptAsync(password, salt, keyLength, options);
        return derived as Buffer;
    }

    /**
     * Async wrapper around `crypto.pbkdf2`. Returns the derived key as
     * a `Buffer`. `digest` is the inner HMAC primitive — typically
     * `sha256`, `sha384`, or `sha512`.
     */
    public static async pbkdf2Async(
        password: Buffer,
        salt: Buffer,
        iterations: number,
        keyLength: number,
        digest: string
    ): Promise<Buffer>
    {
        return await pbkdf2Async(password, salt, iterations, keyLength, digest);
    }

    /**
     * Async wrapper around `crypto.generateKey`. Returns a typed
     * `KeyObject` — the right abstraction for HMAC keys, since it
     * carries `.type === 'secret'` and the algorithm metadata. Future
     * Encryption module work uses the same KeyObject hierarchy for
     * public / private key material, so starting here keeps the two
     * modules aligned.
     */
    public static async generateHmacKeyAsync(bits: number): Promise<KeyObject>
    {
        return await generateKeyAsync("hmac", { length: bits });
    }

    /**
     * Normalise any accepted key shape to a `Buffer`. The `string`
     * branch uses UTF-8 explicitly — never the ambient platform
     * default — so the same key value produces the same bytes
     * regardless of where the framework runs.
     *
     * `KeyObject` arrives from `generateHmacKeyAsync` or userland code
     * that builds keys via `node:crypto.createSecretKey`. Its
     * `.export()` is the canonical way to materialise the underlying
     * bytes.
     */
    public static normaliseKey(key: string | Buffer | KeyObject): Buffer
    {
        if (typeof key === "string")
        {
            return Buffer.from(key, "utf8");
        }

        if (Buffer.isBuffer(key))
        {
            return key;
        }

        // `KeyObject.export()` returns a Buffer for symmetric (secret)
        // keys when no encoding option is supplied. For asymmetric
        // keys this path is not reachable from the Hashing module
        // (HMAC requires a secret key), but the call is still safe —
        // it would throw with a clear node:crypto error in that case.
        return key.export() as Buffer;
    }

    /**
     * Length-safe constant-time equality.
     *
     * `crypto.timingSafeEqual` throws if the two buffers have
     * different lengths — which is correct for the underlying
     * primitive but inconvenient for our callers, since "different
     * length" is just one shape of "not equal". This wrapper absorbs
     * length mismatches into a plain `false` return, so call sites
     * can write `if (timingSafeEqual(a, b)) { ... }` without
     * wrapping in try/catch.
     *
     * The length check itself is *not* a timing leak: an attacker
     * controlling the candidate already knows its length (they
     * supplied it), so the early return reveals nothing.
     */
    public static timingSafeEqual(left: Buffer, right: Buffer): boolean
    {
        if (left.length !== right.length)
        {
            return false;
        }

        return nodeTimingSafeEqual(left, right);
    }
}
