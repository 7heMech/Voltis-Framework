import { HashingError } from "@voltis/modules/Hashing/Errors/HashingError";

/**
 * Thrown by `HashingFrameworkModule.register` (via the work-factor
 * enforcer) when a `hashing.*` config value is **structurally
 * invalid** — i.e. the value is present and not below any numeric
 * floor, but violates a non-numeric constraint the algorithm
 * requires.
 *
 * Distinct from the other two config-error classes in this module:
 *
 *   - {@link HashingConfigMissingError} — the key is absent.
 *   - `HashingConfigBelowMinimumError` — present but below a numeric
 *     security floor.
 *   - `HashingConfigInvalidError` (this class) — present, may be
 *     above any floor, but violates a structural invariant
 *     (e.g. `scrypt.cost` must be a power of two).
 *
 * Distinct fix guidance is the reason for the split: "raise the
 * value" is the right advice for a below-minimum failure; "choose a
 * different value entirely" is the right advice for an invalid one.
 * Surfacing both as the same error type would force the diagnostic
 * message to either confuse a user about why their `16000` was
 * rejected (it's not below `16384` by much, but `16385` would be too)
 * or hide the underlying invariant.
 */
export class HashingConfigInvalidError extends HashingError
{
    public static override readonly displayName: string = "HashingConfigInvalidError";

    public override readonly code = "hashing-config-invalid" as const;

    /**
     * The full config key path (e.g. `"hashing.scrypt.cost"`).
     * Surfaced as a property so handlers can branch on which setting
     * tripped the validator without parsing the message.
     */
    public readonly key: string;

    /**
     * The value the caller supplied, when it is a number: included
     * verbatim so the diagnostic message names the actual invalid
     * input. For a value of the wrong kind it is that kind in words,
     * such as `text`, since such a value may be anything and is never
     * repeated.
     */
    public readonly suppliedValue: number | string;

    /**
     * A short, human-readable description of the constraint that
     * was violated (e.g. `"must be a power of two"`). Surfaced as a
     * field so userland handlers can render their own messages
     * without re-parsing the main `message` string.
     */
    public readonly requirement: string;

    public constructor(
        key: string,
        suppliedValue: number | string,
        requirement: string,
        reason: string,
        options?: { cause?: unknown }
    )
    {
        const describedValue = typeof suppliedValue === "number"
            ? `value ${suppliedValue}`
            : `a value that is ${suppliedValue}`;

        super(
            `Hashing config '${key}' has ${describedValue}, which ${requirement}. ` +
            `${reason} Update '${key}' in 'config/hashing.ts' to a valid value.`,
            options
        );
        this.name = "HashingConfigInvalidError";
        this.key = key;
        this.suppliedValue = suppliedValue;
        this.requirement = requirement;
    }
}
