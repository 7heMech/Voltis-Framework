import type { HashDriver } from "@voltis/modules/Hashing/Drivers/HashDriver";
import type { InvalidHashFormatError } from "@voltis/modules/Hashing/Errors/InvalidHashFormatError";
import { getGlobalHashManager, setGlobalHashManager } from "@voltis/modules/Hashing/Internal/GlobalHashManagerAccessor";
import type { HashManager } from "@voltis/modules/Hashing/HashManager";
import type { HashAlgorithm } from "@voltis/modules/Hashing/Types/HashAlgorithm";
import type { Argon2idHashInfo, HashInfo } from "@voltis/modules/Hashing/Types/HashInfo";
import type { PasswordHashOptions } from "@voltis/modules/Hashing/Types/PasswordHashOptions";
import type { Result } from "@voltis/modules/Utilities/Result/Result";

/**
 * Static facade for password hashing. Mirrors the `Clock` pattern —
 * a thin proxy that delegates every call to the currently bound
 * `HashManager`, so callers can write:
 *
 *   ```ts
 *   const stored = await Hash.make("hunter2");
 *   const valid  = await Hash.verify("hunter2", stored);
 *   const stale  = Hash.needsRehash(stored);
 *   ```
 *
 * without ever touching the container. Bind happens once at boot
 * inside `HashingFrameworkModule.register`; tests can rebind via
 * `Hash.bind(...)` to inject a stub manager.
 *
 * Userland may also constructor-inject `HashManager` directly via
 * the DI container when explicit dependency wiring is preferred —
 * the facade and the injected instance share the same backing
 * object, so behaviour is identical between the two access patterns.
 */
export abstract class Hash
{
    public static readonly displayName: string = "Hash";

    /**
     * Hashes a password with the default driver. The password is
     * normalised to Unicode NFKC first, unless the
     * `hashing.normalisePasswords` setting is off or this call passes
     * `{ normalise: false }`.
     */
    public static async make(plaintext: string, options?: PasswordHashOptions): Promise<string>
    {
        return await getGlobalHashManager().make(plaintext, options);
    }

    /**
     * Checks a password against a stored hash, preparing it as `make`
     * does. `{ normalise: false }` checks the password exactly as it
     * was given, for a hash another system made from a password it
     * did not normalise.
     */
    public static async verify(plaintext: string, storedHash: string, options?: PasswordHashOptions): Promise<boolean>
    {
        return await getGlobalHashManager().verify(plaintext, storedHash, options);
    }

    public static needsRehash(storedHash: string): boolean
    {
        return getGlobalHashManager().needsRehash(storedHash);
    }

    public static inspect(storedHash: string): Result<HashInfo, InvalidHashFormatError>
    {
        return getGlobalHashManager().inspect(storedHash);
    }

    /**
     * Select a non-default driver for one-off use:
     *
     *   ```ts
     *   const legacy = await Hash.driver("bcrypt").make(input);
     *   ```
     *
     * The returned driver carries the framework's current
     * configuration for that algorithm — bcrypt's `cost`, scrypt's
     * `cost`/`blockSize`/`parallelisation`, PBKDF2's `iterations`,
     * etc. — so the produced hash is always consistent with the
     * userland config tree.
     */
    public static driver(name: HashAlgorithm): HashDriver
    {
        return getGlobalHashManager().driver(name);
    }

    /**
     * Re-tune the Argon2id driver's parameters against the current
     * host. Usually invoked automatically by
     * `HashingFrameworkModule.boot` when `hashing.argon2id.calibrate.enabled`
     * is `true`, but can also be called by hand (e.g. before a load
     * test, or during a warm-up phase outside the request path).
     */
    public static async calibrate(options?: { readonly targetMs?: number; readonly maxMemoryMb?: number }): Promise<Argon2idHashInfo>
    {
        return await getGlobalHashManager().calibrate(options);
    }

    /**
     * Replace the bound manager. The DI-resolved `HashManager` is a
     * singleton — re-binding via this method affects the static
     * facade only, not previously-resolved injected references. Use
     * primarily in tests to inject a stub manager that records
     * calls or fakes calibration outcomes.
     */
    public static bind(manager: HashManager): void
    {
        setGlobalHashManager(manager);
    }

    /**
     * Returns the currently bound `HashManager`. Useful for
     * assertions in tests, or as an escape hatch when a caller
     * needs to interrogate driver state directly.
     */
    public static current(): HashManager
    {
        return getGlobalHashManager();
    }
}
