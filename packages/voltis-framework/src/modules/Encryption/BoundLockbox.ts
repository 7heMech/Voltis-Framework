import type { Result } from "@voltis/modules/Utilities/Result";
import type { EncryptionManager } from "@voltis/modules/Encryption/EncryptionManager";
import type { EncryptionError } from "@voltis/modules/Encryption/Errors/EncryptionError";
import type { DecryptOptions } from "@voltis/modules/Encryption/Types/DecryptOptions";
import type { EncryptOptions } from "@voltis/modules/Encryption/Types/EncryptOptions";
import type { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";

/**
 * Chainable, immutable proxy returned by `Lockbox.driver(...)` and
 * `Lockbox.forPurpose(...)`. Carries optional bindings for an
 * algorithm override and / or a purpose, and forwards encrypt /
 * decrypt calls to the underlying `EncryptionManager` with those
 * bindings applied.
 *
 * Both selectors return a fresh `BoundLockbox` rather than mutating
 * the existing one, so the two orderings
 *
 *   ```ts
 *   Lockbox.driver("aes-128-gcm").forPurpose("email-verification").encrypt(value)
 *   Lockbox.forPurpose("email-verification").driver("aes-128-gcm").encrypt(value)
 *   ```
 *
 * produce identical results.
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
 * purpose binding still goes through the manager's
 * `decryptScoped(token, null, ...)` path, which requires the
 * payload to also have no purpose. To decrypt an arbitrary
 * payload of unknown purpose, use the plain `Lockbox.decrypt(token)`
 * — but in practice, code that knows it might encounter mixed
 * purposes should use `Lockbox.inspect(token)` first to discover
 * the purpose and then bind explicitly.
 */
export class BoundLockbox
{
    public static readonly displayName: string = "BoundLockbox";

    private readonly manager: EncryptionManager;
    private readonly algorithm: EncryptionAlgorithm | null;
    private readonly purpose: string | null;

    public constructor(
        manager: EncryptionManager,
        algorithm: EncryptionAlgorithm | null,
        purpose: string | null
    )
    {
        this.manager = manager;
        this.algorithm = algorithm;
        this.purpose = purpose;
    }

    public driver(name: EncryptionAlgorithm): BoundLockbox
    {
        return new BoundLockbox(this.manager, name, this.purpose);
    }

    public forPurpose(purpose: string): BoundLockbox
    {
        return new BoundLockbox(this.manager, this.algorithm, purpose);
    }

    public async encrypt(value: string | Buffer, options?: EncryptOptions): Promise<string>
    {
        return await this.manager.encryptScoped(value, this.algorithm, this.purpose, options);
    }

    public async encryptJson<ValueType>(value: ValueType, options?: EncryptOptions): Promise<string>
    {
        return await this.encrypt(JSON.stringify(value), options);
    }

    public async encryptBuffer(value: Buffer, options?: EncryptOptions): Promise<Buffer>
    {
        return await this.manager.encryptBufferScoped(value, this.algorithm, this.purpose, options);
    }

    public async decrypt(token: string, options?: DecryptOptions): Promise<string>
    {
        return await this.manager.decryptScoped(token, this.purpose, options);
    }

    public async decryptJson<ValueType = unknown>(token: string, options?: DecryptOptions): Promise<ValueType>
    {
        const text = await this.decrypt(token, options);
        return JSON.parse(text) as ValueType;
    }

    public async decryptBuffer(envelope: Buffer, options?: DecryptOptions): Promise<Buffer>
    {
        return await this.manager.decryptBufferScoped(envelope, this.purpose, options);
    }

    public async tryDecrypt(
        token: string,
        options?: DecryptOptions
    ): Promise<Result<string, EncryptionError>>
    {
        return await this.manager.tryDecryptScoped(token, this.purpose, options);
    }
}
