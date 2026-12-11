import { HashingError } from "#voltis/modules/Hashing/Errors/HashingError";

/**
 * Thrown when a hash- or digest-algorithm name is requested that this
 * module does not support. Carries both the requested name and the
 * list of supported names so the error message can offer the caller
 * a concrete fix without a second round-trip.
 *
 * Reached via three paths:
 *   - `Hash.driver("foo")` for an unknown password driver.
 *   - `Hasher.digest(input, { algorithm: "foo" })` for an unknown digest.
 *   - Driver-level passthrough when the runtime crypto library reports
 *     the algorithm is not available (e.g. compliance build of BoringSSL
 *     with an algorithm disabled).
 */
export class UnsupportedAlgorithmError extends HashingError
{
    public static override readonly displayName: string = "UnsupportedAlgorithmError";

    public override readonly code = "hashing-unsupported-algorithm" as const;
    public readonly algorithm: string;
    public readonly supported: readonly string[];

    public constructor(algorithm: string, supported: readonly string[], options?: { cause?: unknown })
    {
        super(
            `Hashing algorithm '${algorithm}' is not supported. ` +
            `Supported algorithms: ${supported.join(", ")}.`,
            options
        );
        this.name = "UnsupportedAlgorithmError";
        this.algorithm = algorithm;
        this.supported = supported;
    }
}
