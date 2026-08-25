import { HashingConfigInvalidError } from "@voltis/modules/Hashing/Errors/HashingConfigInvalidError";
import { InvalidHashFormatError } from "@voltis/modules/Hashing/Errors/InvalidHashFormatError";
import { HashAlgorithm } from "@voltis/modules/Hashing/Types/HashAlgorithm";
import type { HashInfo } from "@voltis/modules/Hashing/Types/HashInfo";
import type { Pbkdf2Digest } from "@voltis/modules/Hashing/Types/Pbkdf2Digest";
import { Result } from "@voltis/modules/Utilities/Result/Result";

/**
 * Internal parsed form of a PHC-shaped password hash. Holds both the
 * user-visible parameters and the raw salt / hash bytes the driver
 * needs to re-derive the digest during verify.
 *
 * Bcrypt's serialised salt + hash are not split out as Buffers because
 * `Bun.password.verify` parses bcrypt strings end-to-end internally;
 * the parser only extracts the cost and version for `needsRehash` and
 * `inspect`. Argon2id, scrypt, and PBKDF2 carry decoded `salt` /
 * `hash` Buffers because their drivers re-derive against them.
 */
export type ParsedPhcString =
    | Argon2idParsed
    | BcryptParsed
    | ScryptParsed
    | Pbkdf2Parsed;

export type Argon2idParsed = {
    readonly algorithm: typeof HashAlgorithm.Argon2id;
    readonly version: number;
    readonly memoryCost: number;
    readonly timeCost: number;
    readonly parallelisation: number;
    readonly salt: Buffer;
    readonly hash: Buffer;
    readonly raw: string;
};

export type BcryptParsed = {
    readonly algorithm: typeof HashAlgorithm.Bcrypt;
    readonly version: string;
    readonly cost: number;
    readonly raw: string;
};

export type ScryptParsed = {
    readonly algorithm: typeof HashAlgorithm.Scrypt;
    readonly cost: number;
    readonly blockSize: number;
    readonly parallelisation: number;
    readonly keyLength: number;
    readonly salt: Buffer;
    readonly hash: Buffer;
    readonly raw: string;
};

export type Pbkdf2Parsed = {
    readonly algorithm: typeof HashAlgorithm.Pbkdf2;
    readonly iterations: number;
    readonly keyLength: number;
    readonly digest: Pbkdf2Digest;
    readonly salt: Buffer;
    readonly hash: Buffer;
    readonly raw: string;
};

// Module-private compiled regexes — created once at module load.
// Lifted above the class so the patterns the bcrypt parser matches
// against are visible alongside the other module-level types and
// before the class that consumes them.
const BCRYPT_PREFIX_REGEX = /^\$2[ayb]\$/;
const BCRYPT_FULL_REGEX   = /^\$2([ayb])\$(\d{2})\$([./A-Za-z0-9]{53})$/;

// ---------------------------------------------------------------------
// Parser defence-in-depth caps
//
// Upper bounds the parser refuses to traverse, even if the regex
// admits the value as legal digits. These exist to defend against
// DoS via crafted PHC strings reaching `Hash.verify` or `Hash.inspect`
// — the most realistic attack surface is an API endpoint that accepts
// a hash string from a request body, a session/cookie path that
// round-trips a hash, or an admin debug surface. Without a ceiling,
// a string like `$argon2id$v=19$m=9999999999,t=999999,p=1$<salt>$<hash>`
// parses successfully and is then handed to `Bun.password.verify`,
// which attempts to allocate the requested memory.
//
// Caps are set well above any legitimate use:
//
//   - `MAX_ARGON2ID_MEMORY_COST_KIB` (4 GiB) is ~64× OWASP's
//     recommended top-end tuple (m=64 MiB at t=1).
//   - `MAX_ARGON2ID_TIME_COST` (1024) is ~200× OWASP's tuples.
//   - `MAX_ARGON2ID_PARALLELISATION` (64) is well above what
//     `Bun.password.hash` / libsodium will ever emit (pinned at 1
//     today). Future-proofs for when the parallelism option is exposed.
//   - `MAX_SCRYPT_BLOCK_SIZE` (32) is 4× RFC 7914's recommended r=8.
//   - `MAX_SCRYPT_PARALLELISATION` (64) mirrors the Argon2id cap.
//
// scrypt's `N` (cost) is already implicitly capped at `2^31` via the
// existing `log2N <= 31` check — no separate constant needed.
//
// Hits these caps return `InvalidHashFormatError` so the consumer
// (driver, manager) sees the same "this string is unparseable"
// signal it already handles, rather than a new error class.
// ---------------------------------------------------------------------

const MAX_ARGON2ID_MEMORY_COST_KIB     = 4 * 1024 * 1024; // 4 GiB
const MAX_ARGON2ID_TIME_COST           = 1024;
const MAX_ARGON2ID_PARALLELISATION     = 64;
const MAX_SCRYPT_BLOCK_SIZE            = 32;
const MAX_SCRYPT_PARALLELISATION       = 64;

/**
 * Parses (and serialises) the PHC-shaped strings produced by every
 * driver in this module.
 *
 * Argon2id and bcrypt follow widely-accepted formats produced by
 * `Bun.password.hash` directly — the parser handles them by inverting
 * that output. scrypt and PBKDF2 have no universally-agreed PHC
 * encoding, so this module defines its own canonical shape for each
 * (documented in the per-algorithm parse methods below). Picking a
 * single format and owning it end-to-end means a hash produced by
 * this module is also verifiable by this module without external
 * registries or per-row metadata.
 *
 * Every public parse path returns `Result<…, InvalidHashFormatError>`
 * because invalid input is a normal outcome of inspecting arbitrary
 * stored data — column mix-ups, truncations, foreign hash formats —
 * and forcing callers to handle the failure case at the type level
 * is exactly what `Result` is for.
 */
export class PhcStringParser
{
    public static readonly displayName: string = "PhcStringParser";

    /**
     * Public `inspect()` entry point. Returns the user-visible
     * `HashInfo` view — no salt / hash bytes exposed.
     */
    public static inspect(input: string): Result<HashInfo, InvalidHashFormatError>
    {
        const parsed = this.parse(input);
        if (parsed.ok === false)
        {
            return parsed;
        }
        return Result.ok(this.toHashInfo(parsed.value));
    }

    /**
     * Internal `verify()` entry point. Returns the parsed form
     * including raw salt + hash bytes — needed by scrypt and PBKDF2
     * drivers to re-derive a comparison digest.
     */
    public static parse(input: string): Result<ParsedPhcString, InvalidHashFormatError>
    {
        if (typeof input !== "string" || input.length === 0)
        {
            return Result.error(new InvalidHashFormatError(input ?? "", "input is empty"));
        }

        if (input.startsWith("$argon2id$"))
        {
            return this.parseArgon2id(input);
        }

        if (input.startsWith("$argon2i$") || input.startsWith("$argon2d$"))
        {
            return Result.error(new InvalidHashFormatError(
                input,
                "argon2i and argon2d are not supported (only argon2id is accepted; rehash with Hash.make to migrate)"
            ));
        }

        if (BCRYPT_PREFIX_REGEX.test(input))
        {
            return this.parseBcrypt(input);
        }

        if (input.startsWith("$scrypt$"))
        {
            return this.parseScrypt(input);
        }

        if (input.startsWith("$pbkdf2-"))
        {
            return this.parsePbkdf2(input);
        }

        return Result.error(new InvalidHashFormatError(
            input,
            "unrecognised PHC prefix — expected $argon2id$, $2[ayb]$, $scrypt$, or $pbkdf2-<digest>$"
        ));
    }

    /**
     * Serialises a scrypt parameter set into our canonical scrypt PHC
     * form: `$scrypt$ln=<log2N>,r=<r>,p=<p>$<salt_b64>$<hash_b64>`.
     * `keyLength` is implicit in the hash byte length.
     */
    public static serialiseScrypt(
        cost: number,
        blockSize: number,
        parallelisation: number,
        salt: Buffer,
        hash: Buffer
    ): string
    {
        // Defence-in-depth invariant: the PHC scrypt format encodes
        // `cost` as `log2(N)`, so a non-power-of-two value cannot be
        // represented losslessly. The framework's
        // `MinimumWorkFactorEnforcer` already rejects non-PoT values
        // at boot via `HashingConfigInvalidError`, so reaching this
        // branch indicates the boot guard was bypassed (or a future
        // refactor introduced a path that constructs `ScryptDriver`
        // outside the framework module). Either case is a bug —
        // throw rather than silently rounding via `Math.round(Math.log2(cost))`,
        // which would produce PHC strings whose `ln=` token
        // disagrees with the actual derivation parameters.
        //
        // Uses the same `Number.isInteger(Math.log2(cost))` predicate
        // as the boot enforcer for consistency; both sites accept
        // exactly the same set of legal values.
        if (Number.isInteger(Math.log2(cost)) === false)
        {
            throw new HashingConfigInvalidError(
                "hashing.scrypt.cost",
                cost,
                "must be a power of two",
                `Reached PhcStringParser.serialiseScrypt with a non-power-of-two cost — ` +
                `this should have been caught at boot by MinimumWorkFactorEnforcer. The ` +
                `PHC scrypt format encodes cost as log2(N) and cannot represent ` +
                `non-power-of-two values losslessly. If you're seeing this error, the boot ` +
                `guard was bypassed (e.g. direct ScryptDriver construction in a test, or a ` +
                `future architectural path that doesn't go through ` +
                `HashingFrameworkModule.register).`,
            );
        }

        const log2N = Math.log2(cost);
        const saltEncoded = salt.toString("base64");
        const hashEncoded = hash.toString("base64");
        return `$scrypt$ln=${log2N},r=${blockSize},p=${parallelisation}$${saltEncoded}$${hashEncoded}`;
    }

    /**
     * Serialises a PBKDF2 parameter set into our canonical form:
     * `$pbkdf2-<digest>$i=<iterations>$<salt_b64>$<hash_b64>`.
     * `keyLength` is implicit in the hash byte length.
     */
    public static serialisePbkdf2(
        digest: Pbkdf2Digest,
        iterations: number,
        salt: Buffer,
        hash: Buffer
    ): string
    {
        const saltEncoded = salt.toString("base64");
        const hashEncoded = hash.toString("base64");
        return `$pbkdf2-${digest}$i=${iterations}$${saltEncoded}$${hashEncoded}`;
    }

    private static parseArgon2id(input: string): Result<ParsedPhcString, InvalidHashFormatError>
    {
        // Format: $argon2id$v=19$m=65536,t=3,p=4$<salt_b64>$<hash_b64>
        // Split on '$' yields 6 parts (leading '' from the initial '$').
        const segments = input.split("$");
        if (segments.length !== 6)
        {
            return Result.error(new InvalidHashFormatError(
                input,
                `expected 6 '$'-delimited segments, found ${segments.length}`
            ));
        }

        const [, algorithmTag, versionTag, paramsTag, saltSegment, hashSegment] = segments as readonly string[] as readonly [string, string, string, string, string, string];

        if (algorithmTag !== "argon2id")
        {
            return Result.error(new InvalidHashFormatError(input, `expected algorithm 'argon2id', found '${algorithmTag}'`));
        }

        const versionMatch = /^v=(\d+)$/.exec(versionTag);
        if (versionMatch === null)
        {
            return Result.error(new InvalidHashFormatError(input, `malformed version segment '${versionTag}'`));
        }

        const paramsMatch = /^m=(\d+),t=(\d+),p=(\d+)$/.exec(paramsTag);
        if (paramsMatch === null)
        {
            return Result.error(new InvalidHashFormatError(input, `malformed parameters segment '${paramsTag}' — expected 'm=<n>,t=<n>,p=<n>'`));
        }

        // Parser defence-in-depth: refuse to traverse crafted PHC
        // strings whose parameters would cause a downstream allocator
        // blow-up. See the module-level cap constants for rationale —
        // every cap sits well above any legitimate Argon2id config.
        const memoryCost = Number.parseInt(paramsMatch[1] as string, 10);
        if (memoryCost > MAX_ARGON2ID_MEMORY_COST_KIB)
        {
            return Result.error(new InvalidHashFormatError(
                input,
                `argon2id memoryCost ${memoryCost} KiB exceeds the parser's defence-in-depth cap of ${MAX_ARGON2ID_MEMORY_COST_KIB} KiB (4 GiB) — refusing to parse to avoid allocator DoS via crafted PHC input`,
            ));
        }

        const timeCost = Number.parseInt(paramsMatch[2] as string, 10);
        if (timeCost > MAX_ARGON2ID_TIME_COST)
        {
            return Result.error(new InvalidHashFormatError(
                input,
                `argon2id timeCost ${timeCost} exceeds the parser's defence-in-depth cap of ${MAX_ARGON2ID_TIME_COST} — refusing to parse to avoid compute-bound DoS via crafted PHC input`,
            ));
        }

        const parallelisation = Number.parseInt(paramsMatch[3] as string, 10);
        if (parallelisation > MAX_ARGON2ID_PARALLELISATION)
        {
            return Result.error(new InvalidHashFormatError(
                input,
                `argon2id parallelism ${parallelisation} exceeds the parser's defence-in-depth cap of ${MAX_ARGON2ID_PARALLELISATION} — refusing to parse to avoid thread-spawn DoS via crafted PHC input`,
            ));
        }

        const saltBuffer = this.decodeBase64Loose(saltSegment);
        const hashBuffer = this.decodeBase64Loose(hashSegment);

        const emptyBytesError = this.rejectEmptySaltOrHash(input, saltBuffer, hashBuffer, "argon2id");
        if (emptyBytesError !== null)
        {
            return Result.error(emptyBytesError);
        }

        return Result.ok({
            algorithm: HashAlgorithm.Argon2id,
            version: Number.parseInt(versionMatch[1] as string, 10),
            memoryCost,
            timeCost,
            parallelisation,
            salt: saltBuffer,
            hash: hashBuffer,
            raw: input,
        });
    }

    private static parseBcrypt(input: string): Result<ParsedPhcString, InvalidHashFormatError>
    {
        // Format: $2[ayb]$<cost>$<22-char-salt><31-char-hash>
        // bcrypt uses a non-standard base64 and stores salt + hash
        // concatenated (no separating '$'). We don't decode the salt
        // here — `Bun.password.verify` re-parses the full string.
        const match = BCRYPT_FULL_REGEX.exec(input);
        if (match === null)
        {
            return Result.error(new InvalidHashFormatError(
                input,
                "bcrypt string does not match the expected $2[ayb]$<cost>$<53chars> shape"
            ));
        }

        const version = match[1] as string;
        const costRaw = match[2] as string;
        const cost = Number.parseInt(costRaw, 10);

        if (Number.isNaN(cost) || cost < 4 || cost > 31)
        {
            return Result.error(new InvalidHashFormatError(input, `bcrypt cost '${costRaw}' is outside the legal [4, 31] range`));
        }

        return Result.ok({
            algorithm: HashAlgorithm.Bcrypt,
            version: `2${version}`,
            cost,
            raw: input,
        });
    }

    private static parseScrypt(input: string): Result<ParsedPhcString, InvalidHashFormatError>
    {
        // Format: $scrypt$ln=14,r=8,p=1$<salt_b64>$<hash_b64>
        const segments = input.split("$");
        if (segments.length !== 5)
        {
            return Result.error(new InvalidHashFormatError(
                input,
                `expected 5 '$'-delimited segments for scrypt, found ${segments.length}`
            ));
        }

        const [, algorithmTag, paramsTag, saltSegment, hashSegment] = segments as readonly string[] as readonly [string, string, string, string, string];

        if (algorithmTag !== "scrypt")
        {
            return Result.error(new InvalidHashFormatError(input, `expected algorithm 'scrypt', found '${algorithmTag}'`));
        }

        const paramsMatch = /^ln=(\d+),r=(\d+),p=(\d+)$/.exec(paramsTag);
        if (paramsMatch === null)
        {
            return Result.error(new InvalidHashFormatError(input, `malformed scrypt parameters '${paramsTag}' — expected 'ln=<n>,r=<n>,p=<n>'`));
        }

        const log2N = Number.parseInt(paramsMatch[1] as string, 10);
        if (log2N < 1 || log2N > 31)
        {
            return Result.error(new InvalidHashFormatError(input, `scrypt log2(N) value ${log2N} is outside the legal [1, 31] range`));
        }

        // scrypt requires every parameter to be ≥ 1. The regex above
        // accepts `r=0` / `p=0` as legal digits, but `node:crypto.scrypt`
        // rejects those at runtime with a generic out-of-range throw —
        // we'd rather refuse the malformed PHC string here and let
        // `Hash.verify` honour its no-throw contract.
        const blockSize = Number.parseInt(paramsMatch[2] as string, 10);
        if (blockSize < 1 || blockSize > MAX_SCRYPT_BLOCK_SIZE)
        {
            return Result.error(new InvalidHashFormatError(
                input,
                `scrypt blockSize ${blockSize} is outside the parser's accepted [1, ${MAX_SCRYPT_BLOCK_SIZE}] range — the upper bound is a defence-in-depth cap against allocator DoS via crafted PHC input; scrypt's memory cost is \`128 × N × r × p\` bytes and crafted \`r\` values can multiply the working set by orders of magnitude`,
            ));
        }

        const parallelisation = Number.parseInt(paramsMatch[3] as string, 10);
        if (parallelisation < 1 || parallelisation > MAX_SCRYPT_PARALLELISATION)
        {
            return Result.error(new InvalidHashFormatError(
                input,
                `scrypt parallelisation ${parallelisation} is outside the parser's accepted [1, ${MAX_SCRYPT_PARALLELISATION}] range — the upper bound is a defence-in-depth cap against thread-spawn / memory-multiplication DoS via crafted PHC input`,
            ));
        }

        const saltBuffer = this.decodeBase64Loose(saltSegment);
        const hashBuffer = this.decodeBase64Loose(hashSegment);

        const emptyBytesError = this.rejectEmptySaltOrHash(input, saltBuffer, hashBuffer, "scrypt");
        if (emptyBytesError !== null)
        {
            return Result.error(emptyBytesError);
        }

        return Result.ok({
            algorithm: HashAlgorithm.Scrypt,
            cost: 2 ** log2N,
            blockSize,
            parallelisation,
            keyLength: hashBuffer.length,
            salt: saltBuffer,
            hash: hashBuffer,
            raw: input,
        });
    }

    private static parsePbkdf2(input: string): Result<ParsedPhcString, InvalidHashFormatError>
    {
        // Format: $pbkdf2-<digest>$i=<iterations>$<salt_b64>$<hash_b64>
        const segments = input.split("$");
        if (segments.length !== 5)
        {
            return Result.error(new InvalidHashFormatError(
                input,
                `expected 5 '$'-delimited segments for pbkdf2, found ${segments.length}`
            ));
        }

        const [, algorithmTag, paramsTag, saltSegment, hashSegment] = segments as readonly string[] as readonly [string, string, string, string, string];

        const algorithmMatch = /^pbkdf2-(sha256|sha384|sha512)$/.exec(algorithmTag);
        if (algorithmMatch === null)
        {
            return Result.error(new InvalidHashFormatError(
                input,
                `expected pbkdf2 algorithm tag 'pbkdf2-sha256|sha384|sha512', found '${algorithmTag}'`
            ));
        }

        const paramsMatch = /^i=(\d+)$/.exec(paramsTag);
        if (paramsMatch === null)
        {
            return Result.error(new InvalidHashFormatError(input, `malformed pbkdf2 parameters '${paramsTag}' — expected 'i=<iterations>'`));
        }

        const iterations = Number.parseInt(paramsMatch[1] as string, 10);
        if (iterations < 1)
        {
            return Result.error(new InvalidHashFormatError(input, `pbkdf2 iteration count must be positive, got ${iterations}`));
        }

        const saltBuffer = this.decodeBase64Loose(saltSegment);
        const hashBuffer = this.decodeBase64Loose(hashSegment);

        const emptyBytesError = this.rejectEmptySaltOrHash(input, saltBuffer, hashBuffer, "pbkdf2");
        if (emptyBytesError !== null)
        {
            return Result.error(emptyBytesError);
        }

        return Result.ok({
            algorithm: HashAlgorithm.Pbkdf2,
            iterations,
            keyLength: hashBuffer.length,
            // The regex above matched exactly `sha256|sha384|sha512`,
            // so the captured group is guaranteed to be one of those —
            // narrow the type accordingly. This is the single cast site
            // for runtime → type bridging; every downstream consumer
            // reads `Pbkdf2Digest` from here without further casts.
            digest: algorithmMatch[1] as Pbkdf2Digest,
            salt: saltBuffer,
            hash: hashBuffer,
            raw: input,
        });
    }

    private static toHashInfo(parsed: ParsedPhcString): HashInfo
    {
        switch (parsed.algorithm)
        {
            case HashAlgorithm.Argon2id:
                return {
                    algorithm: HashAlgorithm.Argon2id,
                    version: parsed.version,
                    memoryCost: parsed.memoryCost,
                    timeCost: parsed.timeCost,
                    parallelisation: parsed.parallelisation,
                };
            case HashAlgorithm.Bcrypt:
                return {
                    algorithm: HashAlgorithm.Bcrypt,
                    version: parsed.version,
                    cost: parsed.cost,
                };
            case HashAlgorithm.Scrypt:
                return {
                    algorithm: HashAlgorithm.Scrypt,
                    cost: parsed.cost,
                    blockSize: parsed.blockSize,
                    parallelisation: parsed.parallelisation,
                    keyLength: parsed.keyLength,
                };
            case HashAlgorithm.Pbkdf2:
                return {
                    algorithm: HashAlgorithm.Pbkdf2,
                    iterations: parsed.iterations,
                    keyLength: parsed.keyLength,
                    digest: parsed.digest,
                };
        }
    }

    /**
     * Decode a base64 segment from a parsed PHC string. Argon2id
     * hashes produced by `Bun.password` emit unpadded base64; our
     * scrypt / pbkdf2 serialiser uses standard padded base64.
     * `Buffer.from(..., "base64")` accepts both shapes natively, so
     * this is a one-liner — but it's named so the call sites read
     * as the parser's intent (decoding a PHC segment) rather than
     * as a raw Buffer cast.
     */
    private static decodeBase64Loose(segment: string): Buffer
    {
        return Buffer.from(segment, "base64");
    }

    /**
     * Reject a parsed PHC string whose salt or hash segment decoded
     * to zero bytes — a crafted input like `$scrypt$ln=14,r=8,p=1$c2FsdA$`
     * (trailing empty hash segment) splits cleanly on `$` and survives
     * the segment-count guard, but `Buffer.from("", "base64")` returns
     * an empty Buffer. Letting that through would corrupt the
     * downstream `keyLength` value (which is derived from
     * `hashBuffer.length`) and feed `0` into `node:crypto.scrypt` /
     * `pbkdf2`, both of which throw on a zero `keylen` —
     * silently breaking the documented `Hash.verify` no-throw
     * contract.
     */
    private static rejectEmptySaltOrHash(
        input: string,
        saltBuffer: Buffer,
        hashBuffer: Buffer,
        algorithmLabel: string,
    ): InvalidHashFormatError | null
    {
        if (saltBuffer.length === 0 || hashBuffer.length === 0)
        {
            return new InvalidHashFormatError(
                input,
                `${algorithmLabel} salt or hash segment decoded to zero bytes`,
            );
        }
        return null;
    }
}

