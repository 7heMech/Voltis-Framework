import { HashingError } from "@voltis/modules/Hashing/Errors/HashingError";

/**
 * Thrown eagerly by `HashingFrameworkModule.register` (via
 * `MinimumWorkFactorEnforcer`) when a `hashing.*` work-factor config
 * value is present but **below the enforced security minimum** for
 * its driver.
 *
 * The framework refuses to construct a driver under parameters weaker
 * than the documented baseline — silent acceptance would produce
 * hashes far below the recommended minimum with no boot-time failure
 * and no console warning, exactly the silent-misconfig footgun the
 * "fail clearly" doctrine exists to prevent.
 *
 * The enforced floors are documented per-driver in
 * `docs/hashing/configuration.md` and live in one place inside
 * `Internal/MinimumWorkFactorEnforcer` so the values, their
 * justification, and the error message paths cannot drift.
 *
 * Distinct from `HashingConfigMissingError` (which fires when a key
 * is absent) — this one fires when a key is present but the value is
 * weaker than the framework will accept.
 */
export class HashingConfigBelowMinimumError extends HashingError
{
    public static override readonly displayName: string = "HashingConfigBelowMinimumError";

    public override readonly code = "hashing-config-below-minimum" as const;

    /**
     * The full config key path (e.g. `"hashing.pbkdf2.iterations"`).
     * Surfaced as a property so handlers can branch on which setting
     * tripped the validator without parsing the message.
     */
    public readonly key: string;

    /**
     * The value the caller supplied — included verbatim so the
     * diagnostic message names the actual misconfigured number.
     */
    public readonly suppliedValue: number;

    /**
     * The minimum the framework enforces for this key + driver-shape
     * combination (e.g. `210000` for `pbkdf2.iterations` when
     * `digest === 'sha512'`).
     */
    public readonly minimum: number;

    public constructor(
        key: string,
        suppliedValue: number,
        minimum: number,
        reason: string,
        options?: { cause?: unknown }
    )
    {
        super(
            `Hashing config '${key}' is ${suppliedValue}, below the enforced security ` +
            `minimum of ${minimum}. ${reason} Raise the value in 'config/hashing.ts' ` +
            `to at least ${minimum}, or change the driver / digest combination if the ` +
            `lower value was intentional for a less-stringent algorithm.`,
            options
        );
        this.name = "HashingConfigBelowMinimumError";
        this.key = key;
        this.suppliedValue = suppliedValue;
        this.minimum = minimum;
    }
}
