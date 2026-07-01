import { Result } from "@voltis/modules/Utilities/Result/Result";
import { BoundLockbox, type BoundLockboxClosures } from "@voltis/modules/Encryption/BoundLockbox";
import type { EncryptionConfigShape } from "@voltis/modules/Encryption/Config/EncryptionConfig";
import { EncryptionDriver } from "@voltis/modules/Encryption/Drivers/EncryptionDriver";
import { EncryptionError } from "@voltis/modules/Encryption/Errors/EncryptionError";
import { InvalidPurposeError } from "@voltis/modules/Encryption/Errors/InvalidPurposeError";
import { TamperedPayloadError } from "@voltis/modules/Encryption/Errors/TamperedPayloadError";
import { UnsupportedAlgorithmError } from "@voltis/modules/Encryption/Errors/UnsupportedAlgorithmError";
import { EnvelopeFields } from "@voltis/modules/Encryption/Internal/EnvelopeFields";
import { KeyManager } from "@voltis/modules/Encryption/KeyManager";
import { PayloadSerializer } from "@voltis/modules/Encryption/PayloadSerializer";
import type { CbcHmacAlgorithm } from "@voltis/modules/Encryption/Types/CbcHmacAlgorithm";
import type { DecryptOptions } from "@voltis/modules/Encryption/Types/DecryptOptions";
import type { DecryptionContext } from "@voltis/modules/Encryption/Types/DecryptionContext";
import type { EncryptedPayload } from "@voltis/modules/Encryption/Types/EncryptedPayload";
import type { EncryptOptions } from "@voltis/modules/Encryption/Types/EncryptOptions";
import { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";
import { KeyUsage } from "@voltis/modules/Encryption/Types/KeyUsage";
import { Hasher } from "@voltis/modules/Hashing/Hasher";
import { DigestAlgorithm } from "@voltis/modules/Hashing/Types/DigestAlgorithm";
import { DigestEncoding } from "@voltis/modules/Hashing/Types/DigestEncoding";
import { InvalidSignatureError } from "@voltis/modules/Encryption/Errors/InvalidSignatureError";
import { SignedTokenSerializer } from "@voltis/modules/Encryption/Internal/SignedTokenSerializer";

/**
 * The engine backing the static `Lockbox` facade and userland's
 * DI-injectable handle for symmetric encryption.
 *
 * Owns three collaborating components:
 *
 *   1. **Driver registry** — `Record<EncryptionAlgorithm,
 *      EncryptionDriver>` populated at boot by
 *      `EncryptionFrameworkModule`. Dispatch for `encrypt` is by
 *      configured default (or caller-bound algorithm); for `decrypt`
 *      by the payload's own `alg` field. Each AEAD driver carries
 *      its own counter-based IV generator (single instance shared
 *      across all AEAD drivers — see `EncryptionFrameworkModule`).
 *   2. **KeyManager** — APP_KEY parsing, kid fingerprinting,
 *      HKDF-based per-purpose key derivation, kid → root-key lookup
 *      across the rotation chain.
 *   3. **PayloadSerializer** — wire-format encode / decode. Performs
 *      structural validation only; never returns plaintext from
 *      decode.
 *
 * The manager is registered as a framework singleton in
 * `EncryptionFrameworkModule.register` and published onto the
 * global accessor so the static `Lockbox` facade can read it
 * without a container round-trip per call.
 *
 * **Public surface** is deliberately minimal: the top-level
 * encrypt / decrypt API, two chainable binding entry points
 * (`forPurpose`, `forDriver`), the raw-driver escape hatch (`driver`),
 * and the two diagnostics (`usesCurrentKey`, `inspect`). The
 * algorithm-and-purpose flat-parameter forms exist as `private
 * doEncrypt` / `doDecrypt` etc. and are captured inside the
 * closures handed to `BoundLockbox` — so userland that holds an
 * `EncryptionManager` reference (via DI) cannot reach them. This
 * keeps the chainable `Lockbox.forPurpose(...).driver(...).encrypt(...)`
 * pattern as the single intended way to bind a call.
 *
 * **Purpose-binding semantics**: a payload encrypted under a
 * specific purpose (via `forPurpose(...)`) is only decryptable when
 * the caller declares the same purpose on decrypt — either via
 * `forPurpose(...)` again or, for the default-purpose case, by
 * calling the plain `decrypt(token)`. Mismatched purpose at decrypt
 * throws `TamperedPayloadError` *before* any cipher work happens,
 * so a missing `forPurpose(...)` is a loud, fast failure rather
 * than a silent wrong-decryption. The envelope's `purpose` field
 * is the authoritative source on decrypt — the cipher's auth tag
 * also catches tampering with that field as a secondary defence.
 */
export class EncryptionManager
{
    public static readonly displayName: string = "EncryptionManager";

    // HMAC-SHA256 signing-key length (bytes) for the sign / verify
    // surface. 32 bytes gives the full SHA-256 security margin; the
    // resulting MAC is 32 bytes → ~43 base64url chars, keeping signed
    // cookies comfortably inside the per-cookie size budget.
    private static readonly SIGNING_KEY_LENGTH: number = 32;

    private readonly drivers: Readonly<Partial<Record<EncryptionAlgorithm, EncryptionDriver>>>;
    private readonly defaultAlgorithm: EncryptionAlgorithm;
    private readonly keyManager: KeyManager;

    public constructor(
        config: EncryptionConfigShape,
        drivers: Readonly<Partial<Record<EncryptionAlgorithm, EncryptionDriver>>>,
        keyManager: KeyManager
    )
    {
        this.drivers = drivers;
        this.defaultAlgorithm = config.default;
        this.keyManager = keyManager;
    }

    // -------------------------------------------------------------
    // Driver / binding selectors
    // -------------------------------------------------------------

    /**
     * Fetch a driver by name (or the default driver with no
     * argument). Raw driver access — useful for advanced callers
     * who need to bypass the manager's envelope / key / AAD flow
     * (custom envelopes, pre-derived keys). Most code reaches
     * drivers through `encrypt` / `decrypt` instead.
     *
     * Pass the typed `EncryptionAlgorithm.*` constant rather than
     * a raw string literal. Both forms compile (the union accepts
     * both) but the constant is the framework's encouraged style.
     */
    public driver(name?: EncryptionAlgorithm): EncryptionDriver
    {
        const targetName = name ?? this.defaultAlgorithm;
        const driver = this.drivers[targetName];
        if (driver === undefined)
        {
            throw new UnsupportedAlgorithmError(targetName, Object.keys(this.drivers));
        }
        return driver;
    }

    /**
     * Return a chainable, manager-bound `BoundLockbox` scoped to a
     * specific purpose. The bound purpose is used for HKDF
     * derivation and for the symmetric purpose check on decrypt.
     */
    public forPurpose(purpose: string): BoundLockbox
    {
        return this.createBoundLockbox(null, purpose);
    }

    /**
     * Return a chainable, manager-bound `BoundLockbox` scoped to a
     * specific driver. Useful when a single call site needs to
     * pin a non-default cipher — pair with `.forPurpose(...)` for
     * combined binding.
     *
     * Pass the typed `EncryptionAlgorithm.*` constant rather than
     * a raw string literal. Both forms compile (the union accepts
     * both) but the constant is the framework's encouraged style.
     */
    public forDriver(algorithm: EncryptionAlgorithm): BoundLockbox
    {
        return this.createBoundLockbox(algorithm, null);
    }

    // -------------------------------------------------------------
    // Top-level encrypt API (default driver, default purpose)
    // -------------------------------------------------------------

    public async encrypt(value: string | Buffer, options?: EncryptOptions): Promise<string>
    {
        return await this.doEncrypt(value, null, null, options);
    }

    public async encryptJson<ValueType>(value: ValueType, options?: EncryptOptions): Promise<string>
    {
        return await this.encrypt(JSON.stringify(value), options);
    }

    public async encryptBuffer(value: Buffer, options?: EncryptOptions): Promise<Buffer>
    {
        return await this.doEncryptBuffer(value, null, null, options);
    }

    // -------------------------------------------------------------
    // Top-level decrypt API (default purpose)
    // -------------------------------------------------------------

    public async decrypt(token: string, options?: DecryptOptions): Promise<string>
    {
        return await this.doDecrypt(token, null, options);
    }

    public async decryptJson<ValueType = unknown>(token: string, options?: DecryptOptions): Promise<ValueType>
    {
        const text = await this.decrypt(token, options);
        return JSON.parse(text) as ValueType;
    }

    public async decryptBuffer(envelope: Buffer, options?: DecryptOptions): Promise<Buffer>
    {
        return await this.doDecryptBuffer(envelope, null, options);
    }

    /**
     * `Result`-returning decrypt variant for callers where "couldn't
     * decrypt" is a normal outcome — e.g. iterating over rows where
     * some may have been encrypted under a long-gone key. Catches
     * every `EncryptionError` subclass; anything else (programmer
     * bugs, native crypto failures) still throws.
     */
    public async tryDecrypt(
        token: string,
        options?: DecryptOptions
    ): Promise<Result<string, EncryptionError>>
    {
        return await this.doTryDecrypt(token, null, options);
    }

    // -------------------------------------------------------------
    // Top-level sign / verify API (default purpose)
    //
    // Value-preserving authentication: the value stays readable (it is
    // recoverable from the token by anyone) while the MAC makes any
    // tampering detectable. Synchronous — HKDF derivation and HMAC are
    // both sync, so there is no driver round-trip to await. Reach for
    // these when the reader must see the value but you need tamper-
    // evidence (signed URLs, JS-readable cookies, webhook payloads);
    // reach for `encrypt` when the value itself must stay hidden.
    // -------------------------------------------------------------

    public sign(value: string | Buffer, options?: EncryptOptions): string
    {
        return this.doSign(value, null, options);
    }

    public verify(token: string, options?: DecryptOptions): string
    {
        return this.doVerify(token, null, options);
    }

    /**
     * `Result`-returning verify variant for callers where "couldn't
     * verify" is a normal outcome — e.g. a signed cookie that fails
     * verification is treated as absent rather than 500ing the request.
     * Catches every `EncryptionError` subclass (malformed token, unknown
     * key, bad signature); anything else still throws.
     */
    public tryVerify(token: string, options?: DecryptOptions): Result<string, EncryptionError>
    {
        return this.doTryVerify(token, null, options);
    }

    // -------------------------------------------------------------
    // Diagnostic API
    // -------------------------------------------------------------

    /**
     * Whether the given payload was encrypted under the current
     * APP_KEY (returns `false` if it was encrypted under an
     * APP_PREVIOUS_KEYS entry, or if the payload cannot be parsed
     * — the latter defensively, since re-encryption is safer than
     * silent skipping).
     */
    public usesCurrentKey(token: string): boolean
    {
        try
        {
            const envelope = PayloadSerializer.decode(token);
            return envelope.kid === this.keyManager.currentKid();
        }
        catch
        {
            // Defensive: a parse failure means "we don't know which
            // key this was encrypted under". Treat as "not current"
            // so callers running re-encryption sweeps will pick it
            // up rather than skip it.
            return false;
        }
    }

    /**
     * Parse a payload and return its metadata without decrypting.
     * Useful for diagnostics, re-encryption planners, and inspect
     * tooling. Returns a `Result` because the parse can fail —
     * callers iterating over data they don't fully trust want a
     * branch, not a throw.
     */
    public inspect(token: string): Result<DecryptionContext, EncryptionError>
    {
        try
        {
            const envelope = PayloadSerializer.decode(token);
            const wasRotated = envelope.kid !== this.keyManager.currentKid();
            return Result.ok({
                usedKid:        envelope.kid,
                usedAlgorithm:  envelope.alg,
                wasRotated,
                purpose:        envelope.purpose ?? null,
                payloadVersion: envelope.v,
            });
        }
        catch (error)
        {
            if (error instanceof EncryptionError)
            {
                return Result.error(error);
            }

            throw error;
        }
    }

    // -------------------------------------------------------------
    // Internal scoped flow — private, reached only via the top-level
    // public methods above or via closures handed to BoundLockbox.
    // -------------------------------------------------------------

    /**
     * Construct a `BoundLockbox` with closures that capture the
     * given `algorithm` and `purpose`. Every chainable call on the
     * returned BoundLockbox flows back through these private
     * methods, so the flat-parameter signatures (algorithm /
     * purpose / options) never appear on the public surface.
     *
     * `rebind` produces a *new* BoundLockbox with one or both
     * bindings changed — used by `BoundLockbox.driver(...)` and
     * `BoundLockbox.forPurpose(...)` to support the immutable
     * chainable shape without leaking a manager reference.
     */
    private createBoundLockbox(algorithm: EncryptionAlgorithm | null, purpose: string | null): BoundLockbox
    {
        // Early surface guard for the AAD boundary-shift invariant.
        // `EnvelopeFields.buildAad` enforces the same rule at the
        // load-bearing choke point, but catching it here means the
        // error fires at the user's `forPurpose(...)` call site
        // (or chained `BoundLockbox.forPurpose(...)`, which routes
        // back through this method via `closures.rebind`) rather
        // than later during encrypt — a much friendlier failure
        // point for the developer. See
        // `EnvelopeFields.buildAad` for the byte-level rationale.
        if (purpose !== null && purpose.includes("\x00") === true)
        {
            throw new InvalidPurposeError("contains-null-byte");
        }

        const closures: BoundLockboxClosures = {
            rebind:        (newAlgorithm, newPurpose) => this.createBoundLockbox(newAlgorithm, newPurpose),
            encrypt:       (value, options) => this.doEncrypt(value, algorithm, purpose, options),
            encryptBuffer: (value, options) => this.doEncryptBuffer(value, algorithm, purpose, options),
            decrypt:       (token, options) => this.doDecrypt(token, purpose, options),
            decryptBuffer: (envelope, options) => this.doDecryptBuffer(envelope, purpose, options),
            tryDecrypt:    (token, options) => this.doTryDecrypt(token, purpose, options),
            sign:          (value, options) => this.doSign(value, purpose, options),
            verify:        (token, options) => this.doVerify(token, purpose, options),
            tryVerify:     (token, options) => this.doTryVerify(token, purpose, options),
        };
        return new BoundLockbox(algorithm, purpose, closures);
    }

    private async doEncrypt(
        value: string | Buffer,
        algorithm: EncryptionAlgorithm | null,
        purpose: string | null,
        options: EncryptOptions | undefined
    ): Promise<string>
    {
        const plaintext = Buffer.isBuffer(value) ? value : Buffer.from(value, "utf8");
        const envelope = await this.encryptToEnvelope(plaintext, algorithm, purpose, options);
        return PayloadSerializer.encode(envelope);
    }

    private async doEncryptBuffer(
        value: Buffer,
        algorithm: EncryptionAlgorithm | null,
        purpose: string | null,
        options: EncryptOptions | undefined
    ): Promise<Buffer>
    {
        const envelope = await this.encryptToEnvelope(value, algorithm, purpose, options);
        return PayloadSerializer.encodeBytes(envelope);
    }

    private async doDecrypt(
        token: string,
        expectedPurpose: string | null,
        options: DecryptOptions | undefined
    ): Promise<string>
    {
        const envelope = PayloadSerializer.decode(token);
        const plaintext = await this.decryptFromEnvelope(envelope, expectedPurpose, options);
        return plaintext.toString("utf8");
    }

    private async doDecryptBuffer(
        envelope: Buffer,
        expectedPurpose: string | null,
        options: DecryptOptions | undefined
    ): Promise<Buffer>
    {
        const parsed = PayloadSerializer.decodeBytes(envelope);
        return await this.decryptFromEnvelope(parsed, expectedPurpose, options);
    }

    private async doTryDecrypt(
        token: string,
        expectedPurpose: string | null,
        options: DecryptOptions | undefined
    ): Promise<Result<string, EncryptionError>>
    {
        try
        {
            const value = await this.doDecrypt(token, expectedPurpose, options);
            return Result.ok(value);
        }
        catch (error)
        {
            if (error instanceof EncryptionError)
            {
                return Result.error(error);
            }

            throw error;
        }
    }

    // -------------------------------------------------------------
    // Internal sign / verify flow — private, reached only via the
    // top-level public methods above or via closures handed to
    // BoundLockbox, so the flat algorithm / purpose forms never appear
    // on the public surface.
    // -------------------------------------------------------------

    private doSign(value: string | Buffer, purpose: string | null, options: EncryptOptions | undefined): string
    {
        const valueBytes = Buffer.isBuffer(value) ? value : Buffer.from(value, "utf8");
        const encodedValue = valueBytes.toString("base64url");
        const { kid, derivedKey } = this.keyManager.deriveCurrent(
            KeyUsage.Signing,
            purpose,
            EncryptionManager.SIGNING_KEY_LENGTH
        );
        const mac = this.computeSignatureMac(encodedValue, derivedKey, purpose, options);

        return SignedTokenSerializer.encode({ kid, encodedValue, mac });
    }

    private doVerify(token: string, expectedPurpose: string | null, options: DecryptOptions | undefined): string
    {
        const parts = SignedTokenSerializer.decode(token);

        // Look up the signing key by the token's kid — this covers
        // rotation, since a previous key still in the rotation chain
        // derives here just as the current one does. An unknown kid
        // throws KeyNotFoundError (an EncryptionError), so `tryVerify`
        // treats it as a normal "couldn't verify" outcome.
        const { derivedKey } = this.keyManager.deriveByKid(
            parts.kid,
            KeyUsage.Signing,
            expectedPurpose,
            EncryptionManager.SIGNING_KEY_LENGTH
        );

        const verified = Hasher.verifyHmac(
            this.buildSignatureInput(parts.encodedValue, expectedPurpose, options),
            derivedKey,
            parts.mac,
            { algorithm: DigestAlgorithm.Sha256, encoding: DigestEncoding.Base64Url }
        );

        if (verified === false)
        {
            throw new InvalidSignatureError();
        }

        return parts.value.toString("utf8");
    }

    private doTryVerify(
        token: string,
        expectedPurpose: string | null,
        options: DecryptOptions | undefined
    ): Result<string, EncryptionError>
    {
        try
        {
            return Result.ok(this.doVerify(token, expectedPurpose, options));
        }
        catch (error)
        {
            if (error instanceof EncryptionError)
            {
                return Result.error(error);
            }

            throw error;
        }
    }

    private computeSignatureMac(
        encodedValue: string,
        derivedKey: Buffer,
        purpose: string | null,
        options: EncryptOptions | undefined
    ): string
    {
        return Hasher.hmac(
            this.buildSignatureInput(encodedValue, purpose, options),
            derivedKey,
            { algorithm: DigestAlgorithm.Sha256, encoding: DigestEncoding.Base64Url }
        );
    }

    /**
     * Build the exact bytes the signing MAC is computed over. Reuses
     * `EnvelopeFields.buildAad` so the version + purpose + caller AAD
     * are bound identically to the encrypt path, then appends the
     * base64url value as the final, null-separated segment. The value
     * is base64url (its alphabet has no 0x00 and no "."), so the
     * separator is unambiguous and the token's "." delimiters never
     * collide with value bytes. Tampering with the value, the bound
     * purpose, or the AAD all change these bytes and so fail the MAC.
     */
    private buildSignatureInput(
        encodedValue: string,
        purpose: string | null,
        options: EncryptOptions | DecryptOptions | undefined
    ): Buffer
    {
        const boundContext = EnvelopeFields.buildAad(EnvelopeFields.PAYLOAD_VERSION, purpose, options?.aad);
        return Buffer.concat([boundContext, Buffer.from([0x00]), Buffer.from(encodedValue, "utf8")]);
    }

    // -------------------------------------------------------------
    // Internal encrypt / decrypt orchestration
    // -------------------------------------------------------------

    private async encryptToEnvelope(
        plaintext: Buffer,
        algorithm: EncryptionAlgorithm | null,
        purpose: string | null,
        options: EncryptOptions | undefined
    ): Promise<EncryptedPayload>
    {
        const driver = this.driver(algorithm ?? undefined);
        const { kid, derivedKey } = this.keyManager.deriveCurrent(KeyUsage.Encryption, purpose, driver.keyLength);
        const aad = EnvelopeFields.buildAad(EnvelopeFields.PAYLOAD_VERSION, purpose, options?.aad);

        const encryptedResult = await driver.encrypt({
            plaintext,
            derivedKey,
            aad,
        });

        return this.composeEnvelope({
            algorithm: driver.algorithm,
            kid,
            iv: encryptedResult.iv,
            ciphertext: encryptedResult.ciphertext,
            tag: encryptedResult.tag,
            mac: encryptedResult.mac,
            macAlgorithm: encryptedResult.macAlgorithm,
            purpose,
        });
    }

    private async decryptFromEnvelope(
        envelope: EncryptedPayload,
        expectedPurpose: string | null,
        options: DecryptOptions | undefined
    ): Promise<Buffer>
    {
        // The envelope's `purpose` is the authoritative source on
        // decrypt. Caller's bound purpose (`expectedPurpose`) must
        // match it — undefined-vs-null on the envelope normalises
        // to `null` for the comparison. Mismatch throws before any
        // cipher work happens, so a missing `forPurpose(...)` at
        // the call site is a loud, fast failure rather than a
        // silent wrong-decryption.
        const envelopePurpose = envelope.purpose ?? null;
        if (expectedPurpose !== envelopePurpose)
        {
            throw new TamperedPayloadError(envelope.alg);
        }

        const driver = this.driver(envelope.alg);
        const { derivedKey } = this.keyManager.deriveByKid(
            envelope.kid,
            KeyUsage.Encryption,
            envelopePurpose,
            driver.keyLength
        );
        const aad = EnvelopeFields.buildAad(envelope.v, envelopePurpose, options?.aad);

        return await driver.decrypt({
            ciphertext:   envelope.data,
            derivedKey,
            iv:           envelope.iv,
            aad,
            tag:          envelope.tag,
            mac:          envelope.mac,
            macAlgorithm: envelope.macAlg,
        });
    }

    /**
     * Build the typed `EncryptedPayload` from a driver's output.
     * The presence of optional fields mirrors the driver's
     * decision — AEAD drivers populate `tag`, the CBC driver
     * populates `mac` + `macAlgorithm`. The serializer enforces
     * the per-algorithm field-presence rules on read.
     *
     * The optional fields are explicitly typed as `T | undefined`
     * (rather than just `T?`) so the call site can pass driver
     * output (`result.tag`, etc.) directly under
     * `exactOptionalPropertyTypes: true`. The body's
     * `!== undefined` branches turn that input into either an
     * absent key or a present key on the resulting envelope.
     */
    private composeEnvelope(parts: {
        algorithm: EncryptionAlgorithm;
        kid: string;
        iv: Buffer;
        ciphertext: Buffer;
        tag: Buffer | undefined;
        mac: Buffer | undefined;
        macAlgorithm: CbcHmacAlgorithm | undefined;
        purpose: string | null;
    }): EncryptedPayload
    {
        const envelope: EncryptedPayload = {
            v:    EnvelopeFields.PAYLOAD_VERSION,
            alg:  parts.algorithm,
            kid:  parts.kid,
            iv:   parts.iv,
            data: parts.ciphertext,
            ...(parts.tag !== undefined ? { tag: parts.tag } : {}),
            ...(parts.mac !== undefined ? { mac: parts.mac } : {}),
            ...(parts.macAlgorithm !== undefined ? { macAlg: parts.macAlgorithm } : {}),
            ...(parts.purpose !== null ? { purpose: parts.purpose } : {}),
        };
        
        return envelope;
    }
}
