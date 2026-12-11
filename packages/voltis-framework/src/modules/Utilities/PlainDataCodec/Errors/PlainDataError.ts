import type { PlainDataRefusalReason } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataRefusalReason";

/**
 * Thrown by `PlainDataCodec` when a value is not plain data, naming
 * where in the value and why, never the value itself. A mechanism
 * failure, so it extends `Error` directly.
 *
 * A module that carries data through the codec usually catches this and
 * throws an error of its own, worded for what it carries, with this
 * error's `path` and `reason`.
 */
export class PlainDataError extends Error
{
    public static readonly displayName: string = "PlainDataError";

    public readonly code = "plain-data-refused" as const;

    /** Where in the value, such as `value.user.tags[2]`. */
    public readonly path: string;

    public readonly reason: PlainDataRefusalReason;

    /** The reason an extension gave, when `reason` is `extension`. */
    public readonly extensionReason: string | null;

    /**
     * The sentence that says why, as the message ends: an extension's own
     * for a value it refused, else what `describe()` gives for the reason.
     */
    public readonly description: string;

    public constructor(
        path: string,
        reason: PlainDataRefusalReason,
        options?: { extensionReason?: string; extensionDescription?: string; cause?: unknown }
    )
    {
        const description = options?.extensionDescription ?? PlainDataError.describe(reason);

        super(`${path} is not plain data: ${description}`, options?.cause === undefined ? undefined : { cause: options.cause });
        this.name = "PlainDataError";
        this.description = description;
        this.path = path;
        this.reason = reason;
        this.extensionReason = options?.extensionReason ?? null;
    }

    /**
     * The sentence that says what `reason` means, written to follow a
     * colon: "it is undefined. Leave the key out, or use null."
     */
    public static describe(reason: PlainDataRefusalReason): string
    {
        switch (reason)
        {
            case "undefined":
                return "it is undefined. Leave the key out, or use null.";
            case "not-finite":
                return "it is NaN or an infinity, which JSON cannot hold.";
            case "bigint":
                return "it is a bigint, which JSON cannot hold. Carry it as a string.";
            case "date":
                return "it is a Date, which would come back as text.";
            case "collection":
                return "it is a Map or a Set. Use an array or a plain object instead.";
            case "function":
                return "it is a function.";
            case "symbol":
                return "it is a symbol.";
            case "class-instance":
                return "it is a class instance. Carry plain data, such as a value object's own value, and rebuild the object where the data is read.";
            case "cycle":
                return "it refers back to itself.";
            case "too-deep":
                return "it is nested too deeply to store.";
            case "sparse-array":
                return "it is an array with holes, which JSON would turn into nulls.";
            case "array-property":
                return "it is an array with properties of its own beside its elements, which JSON would drop.";
            case "symbol-key":
                return "it has a symbol key, which JSON would drop.";
            case "accessor":
                return "it is a getter or a setter. Carry the value itself.";
            case "lone-surrogate":
                return "it holds a lone surrogate, half of a UTF-16 pair, which has no UTF-8 form.";
            case "nul":
                return "it holds a NUL character, which a database cannot store in a document.";
            case "dangerous-key":
                return "it has a prototype-polluting key, an own __proto__ or a constructor.prototype.";
            case "reserved-key":
                return "it uses the key reserved for tagging values.";
            case "extension":
                return "an extension refused it.";
            case "unknown-tag":
                return "it has a tag that none of the extensions given knows, so newer code may have written it.";
            case "malformed-tagged-value":
                return "it is a tagged value that cannot be read back.";
        }
    }
}
