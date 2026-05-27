import { EncryptionError } from "@voltis/modules/Encryption/Errors/EncryptionError";

/**
 * Thrown when a cipher algorithm is requested that this module does
 * not have a registered driver for. Reached via three paths:
 *
 *   - `Lockbox.driver("foo")` for an unknown name.
 *   - `EncryptionManager.decrypt(token)` when the envelope's `alg`
 *     field names a driver that was never registered. With the v1
 *     defaults every cipher always registers, so this branch is
 *     reachable only when a custom framework-module subclass drops
 *     a driver from the registry.
 *   - `EncryptionFrameworkModule.register` when `encryption.default`
 *     names an algorithm with no driver.
 *
 * Carries both the requested name and the list of supported names so
 * the error message offers the caller a concrete fix without a second
 * round-trip.
 */
export class UnsupportedAlgorithmError extends EncryptionError
{
    public static override readonly displayName: string = "UnsupportedAlgorithmError";

    public override readonly code = "encryption-unsupported-algorithm" as const;
    public readonly algorithm: string;
    public readonly supported: readonly string[];

    public constructor(algorithm: string, supported: readonly string[], options?: { cause?: unknown })
    {
        super(
            `Encryption algorithm '${algorithm}' is not supported. ` +
            `Supported algorithms: ${supported.join(", ")}.`,
            options
        );
        this.name = "UnsupportedAlgorithmError";
        this.algorithm = algorithm;
        this.supported = supported;
    }
}
