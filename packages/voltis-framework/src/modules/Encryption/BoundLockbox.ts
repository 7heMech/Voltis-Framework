import type { Result } from "@voltis/modules/Utilities/Result/Result";
import type { EncryptionError } from "@voltis/modules/Encryption/Errors/EncryptionError";
import type { DecryptOptions } from "@voltis/modules/Encryption/Types/DecryptOptions";
import type { EncryptOptions } from "@voltis/modules/Encryption/Types/EncryptOptions";
import type { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";

/**
 * Closure surface that `BoundLockbox` invokes for every chainable
 * operation. The `EncryptionManager` produces one of these per
 * `createBoundLockbox(algorithm, purpose)` call, with the algorithm
 * and purpose captured in each closure. This means `BoundLockbox`
 * never holds a manager reference and therefore cannot reach the
 * manager's private orchestration methods — userland that holds a
 * `BoundLockbox` only sees the closure surface, which is exactly the
 * intended public API.
 *
 * The shape is intentionally minimal:
 *   - `rebind` exists so `BoundLockbox.driver(...)` /
 *     `BoundLockbox.forPurpose(...)` can produce a *new* bound
 *     instance with one or both bindings changed, without leaking
 *     access to the manager.
 *   - The five operation closures each take just `(value, options)`
 *     because the algorithm and purpose are already captured.
 *
 * Not exported from `voltis/encryption` — it's an internal contract
 * between `EncryptionManager` and `BoundLockbox`.
 */
export type BoundLockboxClosures = {
    readonly rebind:        (algorithm: EncryptionAlgorithm | null, purpose: string | null) => BoundLockbox;
    readonly encrypt:       (value: string | Buffer, options?: EncryptOptions) => Promise<string>;
    readonly encryptBuffer: (value: Buffer, options?: EncryptOptions) => Promise<Buffer>;
    readonly decrypt:       (token: string, options?: DecryptOptions) => Promise<string>;
    readonly decryptBuffer: (envelope: Buffer, options?: DecryptOptions) => Promise<Buffer>;
    readonly tryDecrypt:    (token: string, options?: DecryptOptions) => Promise<Result<string, EncryptionError>>;
    readonly sign:          (value: string | Buffer, options?: EncryptOptions) => string;
    readonly verify:        (token: string, options?: DecryptOptions) => string;
    readonly tryVerify:     (token: string, options?: DecryptOptions) => Result<string, EncryptionError>;
};

/**
 * Chainable, immutable proxy returned by `Lockbox.driver(...)` and
 * `Lockbox.forPurpose(...)` (and by the manager-level
 * `forPurpose` / `forDriver` counterparts). Carries optional
 * bindings for an algorithm override and / or a purpose, and
 * forwards encrypt / decrypt calls through its closures struct to
 * the underlying `EncryptionManager`.
 *
 * Both selectors return a fresh `BoundLockbox` rather than mutating
 * the existing one, so the two orderings
 *
 *   ```ts
 *   Lockbox.driver(EncryptionAlgorithm.Aes128Gcm).forPurpose("email-verification").encrypt(value)
 *   Lockbox.forPurpose("email-verification").driver(EncryptionAlgorithm.Aes128Gcm).encrypt(value)
 *   ```
 *
 * produce identical results.
 *
 * **No manager reference is held**: every operation flows through
 * the `closures` struct supplied at construction, which captures
 * the manager via closure scope. Userland inspecting a
 * `BoundLockbox` cannot reach the manager's private orchestration
 * methods — this is the encapsulation the closure-bound pattern
 * exists to provide.
 *
 * `BoundLockbox` is **not** exported from `voltis/encryption`'s
 * public surface. Userland reaches it only through the static
 * facade's chainable methods, which keeps the binding shape free
 * to evolve without breaking the public API.
 *
 * **Decrypt semantics**: a `BoundLockbox` whose `purpose` is set
 * enforces purpose-symmetry on decrypt — the payload's `purpose`
 * field must equal the bound value, otherwise `TamperedPayloadError`
 * fires before any cipher work happens. A `BoundLockbox` with no
 * purpose binding still requires the payload to also have no
 * purpose. To decrypt an arbitrary payload of unknown purpose, use
 * `Lockbox.inspect(token)` first to discover the purpose and then
 * bind explicitly.
 */
export class BoundLockbox
{
    public static readonly displayName: string = "BoundLockbox";

    private readonly algorithm: EncryptionAlgorithm | null;
    private readonly purpose: string | null;
    private readonly closures: BoundLockboxClosures;

    public constructor(
        algorithm: EncryptionAlgorithm | null,
        purpose: string | null,
        closures: BoundLockboxClosures
    )
    {
        this.algorithm = algorithm;
        this.purpose = purpose;
        this.closures = closures;
    }

    /**
     * Rebind this chain to a different cipher. Pass the typed
     * `EncryptionAlgorithm.*` constant rather than a raw string
     * literal — both compile (the union accepts both forms) but
     * the constant surfaces in IDE autocomplete and reads as
     * intentional API usage rather than a stringly-typed lookup.
     */
    public driver(name: EncryptionAlgorithm): BoundLockbox
    {
        return this.closures.rebind(name, this.purpose);
    }

    public forPurpose(purpose: string): BoundLockbox
    {
        return this.closures.rebind(this.algorithm, purpose);
    }

    public async encrypt(value: string | Buffer, options?: EncryptOptions): Promise<string>
    {
        return await this.closures.encrypt(value, options);
    }

    public async encryptJson<ValueType>(value: ValueType, options?: EncryptOptions): Promise<string>
    {
        return await this.encrypt(JSON.stringify(value), options);
    }

    public async encryptBuffer(value: Buffer, options?: EncryptOptions): Promise<Buffer>
    {
        return await this.closures.encryptBuffer(value, options);
    }

    public async decrypt(token: string, options?: DecryptOptions): Promise<string>
    {
        return await this.closures.decrypt(token, options);
    }

    public async decryptJson<ValueType = unknown>(token: string, options?: DecryptOptions): Promise<ValueType>
    {
        const text = await this.decrypt(token, options);
        return JSON.parse(text) as ValueType;
    }

    public async decryptBuffer(envelope: Buffer, options?: DecryptOptions): Promise<Buffer>
    {
        return await this.closures.decryptBuffer(envelope, options);
    }

    public async tryDecrypt(
        token: string,
        options?: DecryptOptions
    ): Promise<Result<string, EncryptionError>>
    {
        return await this.closures.tryDecrypt(token, options);
    }

    /**
     * Produce a value-preserving signed token bound to this chain's
     * purpose. The value stays readable; the MAC makes tampering
     * detectable. Synchronous — see `EncryptionManager.sign`.
     */
    public sign(value: string | Buffer, options?: EncryptOptions): string
    {
        return this.closures.sign(value, options);
    }

    public verify(token: string, options?: DecryptOptions): string
    {
        return this.closures.verify(token, options);
    }

    public tryVerify(token: string, options?: DecryptOptions): Result<string, EncryptionError>
    {
        return this.closures.tryVerify(token, options);
    }
}
