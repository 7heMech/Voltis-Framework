import { HashingError } from "#voltis/modules/Hashing/Errors/HashingError";

/**
 * Thrown by `Hash.make()` for text that is not well-formed: it holds a
 * lone surrogate, half of a pair the text does not complete. Such text
 * has no UTF-8 form of its own. Encoded, each lone surrogate becomes
 * U+FFFD, so it would be hashed as the same bytes as other text, and the
 * hash would verify for both. A password a person typed is always
 * well-formed, so this text came from code, or from input a request did
 * not check. The message never repeats the text.
 */
export class MalformedPlaintextError extends HashingError
{
    public static override readonly displayName: string = "MalformedPlaintextError";

    public override readonly code = "hashing-malformed-plaintext" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "Hash.make() was given text that is not well-formed: it holds a lone surrogate, which has no UTF-8 form, " +
            "so it would be hashed as the same bytes as other text. Check a password with a validation rule before " +
            "hashing it.",
            options
        );
        this.name = "MalformedPlaintextError";
    }
}
