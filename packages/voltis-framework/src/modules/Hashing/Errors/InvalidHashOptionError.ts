import { HashingError } from "@voltis/modules/Hashing/Errors/HashingError";

/**
 * Thrown by `Hash.make()` and `Hash.verify()` when an option of the
 * call holds a value the option cannot take. TypeScript refuses such a
 * call from typed code, so this is what a JavaScript caller, or a value
 * read from elsewhere and cast, meets at runtime.
 *
 * The message names the option and the kind of value it was given, and
 * never the value: a call that hashes a password must not write
 * anything it was handed into an error.
 */
export class InvalidHashOptionError extends HashingError
{
    public static override readonly displayName: string = "InvalidHashOptionError";

    public override readonly code = "hashing-invalid-option" as const;

    /** The option that held the value, such as `normalise`. */
    public readonly optionName: string;

    public constructor(optionName: string, requirement: string, receivedKind: string, options?: { cause?: unknown })
    {
        super(
            `The '${optionName}' option of Hash.make() and Hash.verify() ${requirement}, and this call passed ${receivedKind}.`,
            options
        );
        this.name = "InvalidHashOptionError";
        this.optionName = optionName;
    }
}
