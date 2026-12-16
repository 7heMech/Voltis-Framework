import type { Result } from "#voltis/modules/Utilities/Result/Result";
import type { BoundLockbox } from "#voltis/modules/Encryption/BoundLockbox";
import type { EncryptionManager } from "#voltis/modules/Encryption/EncryptionManager";
import type { EncryptionError } from "#voltis/modules/Encryption/Errors/EncryptionError";
import { getGlobalEncryptionManager, setGlobalEncryptionManager } from "#voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import type { DecryptOptions } from "#voltis/modules/Encryption/Types/DecryptOptions";
import type { DecryptionContext } from "#voltis/modules/Encryption/Types/DecryptionContext";
import type { EncryptOptions } from "#voltis/modules/Encryption/Types/EncryptOptions";
import type { EncryptionAlgorithm } from "#voltis/modules/Encryption/Types/EncryptionAlgorithm";

/**
 * Static facade for symmetric encryption — userland's primary
 * entry point. Mirrors `Hash` in shape: every method delegates to
 * the currently bound `EncryptionManager` so callers can write:
 *
 *   ```ts
 *   const token = await Lockbox.encrypt("sensitive value");
 *   const value = await Lockbox.decrypt(token);
 *
 *   const scoped = await Lockbox.forPurpose("email-verification").encrypt(userId);
 *   const back   = await Lockbox.forPurpose("email-verification").decrypt(scoped);
 *
 *   const cbc    = await Lockbox.driver(EncryptionAlgorithm.Aes256Cbc).encrypt(value); // legacy interop
 *   ```
 *
 * Binding happens once at boot in
 * `EncryptionFrameworkModule.register`; tests can rebind via
 * `Lockbox.bind(...)` to inject a stub manager.
 *
 * Userland may also constructor-inject `EncryptionManager` directly
 * via the DI container when explicit dependency wiring is preferred
 * — the facade and the injected instance share the same backing
 * object.
 */
export abstract class Lockbox
{
    public static readonly displayName: string = "Lockbox";

    // -------------------------------------------------------------
    // Encrypt — default driver, default purpose
    // -------------------------------------------------------------

    public static async encrypt(value: string | Buffer, options?: EncryptOptions): Promise<string>
    {
        return await getGlobalEncryptionManager().encrypt(value, options);
    }

    public static async encryptJson<ValueType>(value: ValueType, options?: EncryptOptions): Promise<string>
    {
        return await getGlobalEncryptionManager().encryptJson(value, options);
    }

    public static async encryptBuffer(value: Buffer, options?: EncryptOptions): Promise<Buffer>
    {
        return await getGlobalEncryptionManager().encryptBuffer(value, options);
    }

    // -------------------------------------------------------------
    // Decrypt — default purpose
    // -------------------------------------------------------------

    public static async decrypt(token: string, options?: DecryptOptions): Promise<string>
    {
        return await getGlobalEncryptionManager().decrypt(token, options);
    }

    public static async decryptJson<ValueType = unknown>(token: string, options?: DecryptOptions): Promise<ValueType>
    {
        return await getGlobalEncryptionManager().decryptJson<ValueType>(token, options);
    }

    public static async decryptBuffer(envelope: Buffer, options?: DecryptOptions): Promise<Buffer>
    {
        return await getGlobalEncryptionManager().decryptBuffer(envelope, options);
    }

    /**
     * `Result`-returning decrypt for callers where a failed decrypt
     * is a normal flow. See the `EncryptionManager.tryDecrypt`
     * JSDoc for the use case.
     */
    public static async tryDecrypt(
        token: string,
        options?: DecryptOptions
    ): Promise<Result<string, EncryptionError>>
    {
        return await getGlobalEncryptionManager().tryDecrypt(token, options);
    }

    // -------------------------------------------------------------
    // Sign / verify — value-preserving authentication
    //
    // The value stays readable (recoverable from the token by anyone)
    // while the MAC makes tampering detectable. Synchronous, unlike
    // encrypt / decrypt — there is no cipher driver to await. Use for
    // signed URLs, JS-readable cookies, and webhook payloads; use
    // encrypt when the value itself must stay hidden.
    //
    //   ```ts
    //   const token = Lockbox.sign("locale=en-GB");
    //   const value = Lockbox.tryVerify(token);     // Result<string, EncryptionError>
    //
    //   const scoped = Lockbox.forPurpose("cookie").sign(value, { aad: name });
    //   ```
    // -------------------------------------------------------------

    public static sign(value: string | Buffer, options?: EncryptOptions): string
    {
        return getGlobalEncryptionManager().sign(value, options);
    }

    public static verify(token: string, options?: DecryptOptions): string
    {
        return getGlobalEncryptionManager().verify(token, options);
    }

    public static tryVerify(token: string, options?: DecryptOptions): Result<string, EncryptionError>
    {
        return getGlobalEncryptionManager().tryVerify(token, options);
    }

    // -------------------------------------------------------------
    // Chainable selectors
    // -------------------------------------------------------------

    /**
     * Pin a non-default cipher for one-off use:
     *
     *   ```ts
     *   const legacy = await Lockbox.driver(EncryptionAlgorithm.Aes256Cbc).encrypt(value);
     *   ```
     *
     * Pass the typed `EncryptionAlgorithm.*` constant rather than
     * a raw string literal. The signature accepts both (the typed
     * constant resolves to the matching string at compile time),
     * but the constant form is the framework's encouraged style:
     * it surfaces in IDE autocomplete, survives a future
     * refactor if string values ever change, and reads as
     * intentional API usage rather than a stringly-typed lookup.
     *
     * Returns a `BoundLockbox` rather than a raw driver so the
     * downstream encrypt/decrypt API stays full-fat (purpose
     * chaining, JSON / Buffer variants, etc.). For raw driver
     * access bypassing the manager's envelope flow, use
     * `Lockbox.current().driver(name)`.
     */
    public static driver(name: EncryptionAlgorithm): BoundLockbox
    {
        return getGlobalEncryptionManager().forDriver(name);
    }

    /**
     * Pin a purpose for derived-key isolation:
     *
     *   ```ts
     *   const token = await Lockbox.forPurpose("email-verification").encrypt(userId);
     *   const value = await Lockbox.forPurpose("email-verification").decrypt(token);
     *   ```
     *
     * On decrypt, the bound purpose is enforced symmetrically
     * against the payload's `purpose` field — mismatch throws
     * `TamperedPayloadError` before cipher work.
     */
    public static forPurpose(purpose: string): BoundLockbox
    {
        return getGlobalEncryptionManager().forPurpose(purpose);
    }

    // -------------------------------------------------------------
    // Diagnostic API
    // -------------------------------------------------------------

    public static usesCurrentKey(token: string): boolean
    {
        return getGlobalEncryptionManager().usesCurrentKey(token);
    }

    public static inspect(token: string): Result<DecryptionContext, EncryptionError>
    {
        return getGlobalEncryptionManager().inspect(token);
    }

    // -------------------------------------------------------------
    // Test / advanced utilities
    // -------------------------------------------------------------

    /**
     * Replace the bound manager. The DI-resolved
     * `EncryptionManager` is a singleton — re-binding affects the
     * static facade only, not previously-resolved injected
     * references. Use primarily in tests to inject a stub manager.
     */
    public static bind(manager: EncryptionManager): void
    {
        setGlobalEncryptionManager(manager);
    }

    /**
     * Currently bound `EncryptionManager`. Useful for assertions in
     * tests or as an escape hatch for raw driver access.
     */
    public static current(): EncryptionManager
    {
        return getGlobalEncryptionManager();
    }
}

