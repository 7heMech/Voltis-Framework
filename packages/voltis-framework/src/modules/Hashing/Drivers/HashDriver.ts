import type { InvalidHashFormatError } from "#voltis/modules/Hashing/Errors/InvalidHashFormatError";
import type { HashAlgorithm } from "#voltis/modules/Hashing/Types/HashAlgorithm";
import type { HashInfo } from "#voltis/modules/Hashing/Types/HashInfo";
import type { Result } from "#voltis/modules/Utilities/Result/Result";

/**
 * The contract every password-hashing driver satisfies. Subclasses
 * are constructed once per process by `HashingFrameworkModule`,
 * held by `HashManager` in its driver registry, and selected either
 * by name (`Hash.driver('bcrypt')`) or by inferred algorithm at
 * verify time (the manager parses the stored hash's PHC prefix and
 * dispatches to the matching driver).
 *
 * The four-method surface is intentionally minimal:
 *
 *   - `make` receives a `Buffer` rather than a `string`. The manager
 *     applies the pepper (HMAC-SHA512 of the password) before
 *     handing input to the driver, so the driver never sees raw
 *     plaintext — and never has to decide how to encode it.
 *   - `verify` returns `boolean` and collapses every failure mode
 *     (malformed input, algorithm mismatch, digest mismatch) to
 *     `false`. Call sites only need to branch on the boolean.
 *   - `needsRehash` lets the manager detect when a stored hash was
 *     produced under weaker parameters than the current config.
 *   - `inspect` returns `Result<HashInfo, …>` (not throwing) because
 *     inspection of arbitrary stored data is a parser problem and
 *     `Result` is the framework's canonical parser shape.
 *
 * Userland can extend this class to add a custom driver — the
 * Hashing module never relies on `instanceof HashDriver` checks,
 * only on the abstract method shapes, so subclasses are first-class
 * citizens of the registry.
 */
export abstract class HashDriver
{
    public static readonly displayName: string = "HashDriver";

    /**
     * The algorithm token this driver implements. Used as the
     * registry key inside `HashManager.drivers` — must be one of the
     * `HashAlgorithm` literals so the dispatch table stays exhaustive
     * at the type level.
     */
    public abstract readonly algorithm: HashAlgorithm;

    /**
     * Produce a PHC-serialised hash of the prepared input. The
     * driver owns salt generation, parameter binding, and output
     * formatting; the manager has already applied the pepper, so
     * the input here is the 64-byte HMAC output (or the raw UTF-8
     * password bytes if no pepper is configured).
     */
    public abstract make(preparedInput: Buffer): Promise<string>;

    /**
     * Constant-time verification against a previously produced hash.
     * Returns `false` (never throws) when the stored hash is
     * malformed, when the algorithm tag does not match this driver,
     * or when the digest does not match — every failure path
     * collapses to "not verified" so the call site only has to
     * branch on the boolean.
     */
    public abstract verify(preparedInput: Buffer, storedHash: string): Promise<boolean>;

    /**
     * Whether the stored hash should be regenerated under this
     * driver's current parameters. Returns `true` when:
     *   - the stored hash is unparseable (defensive — force rehash
     *     rather than continue trusting opaque data),
     *   - the stored algorithm does not match `this.algorithm`,
     *   - any work-factor parameter is weaker than the current
     *     driver config.
     *
     * The algorithm-mismatch case at the *manager* level (default
     * driver changed, all hashes should migrate) is handled in
     * `HashManager.needsRehash` before reaching the driver.
     */
    public abstract needsRehash(storedHash: string): boolean;

    /**
     * Parse the stored hash into a user-visible `HashInfo`. The
     * `Result.error` branch carries `InvalidHashFormatError` with the
     * offending input (truncated) for diagnostics.
     */
    public abstract inspect(storedHash: string): Result<HashInfo, InvalidHashFormatError>;
}
