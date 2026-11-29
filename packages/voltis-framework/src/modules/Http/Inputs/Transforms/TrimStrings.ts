import type { InputTransform } from "@voltis/modules/Http/Inputs/Transforms/InputTransform";
import { StringLeafWalker } from "@voltis/modules/Utilities/StringLeafWalker/StringLeafWalker";

/**
 * Built-in input transform: trims leading and trailing whitespace from
 * every string value in the parsed request input. Declared before
 * `ConvertEmptyStringsToNull` in the default kernel list so a
 * whitespace-only field (`"   "`) collapses to `""` and is then
 * converted to `null`.
 *
 * A field whose name contains `password`, whatever its case, is left as
 * it was typed: a password is hashed exactly as the visitor entered it,
 * and trimming it here would change it on the web and nowhere else. To
 * leave other fields alone, extend the class, override
 * `neverTrimmedNames()`, and list the subclass in the HTTP kernel's
 * `inputTransforms` in place of this one:
 *
 *     export class TrimInputStrings extends TrimStrings
 *     {
 *         protected override neverTrimmedNames(): readonly string[]
 *         {
 *             return ["password", "passphrase"];
 *         }
 *     }
 */
export class TrimStrings implements InputTransform
{
    public static readonly displayName: string = "TrimStrings";

    /** What `neverTrimmedNames()` answers unless a subclass says otherwise. */
    public static readonly DEFAULT_NEVER_TRIMMED_NAMES: readonly string[] = ["password"];

    public apply(input: unknown): unknown
    {
        const neverTrimmedNameParts = this.neverTrimmedNames().map((namePart) => namePart.toLowerCase());

        return StringLeafWalker.walk(input, (leaf, key) =>
        {
            return TrimStrings.isNeverTrimmed(key, neverTrimmedNameParts) ? leaf : leaf.trim();
        });
    }

    /**
     * A string is left untrimmed when its field's name contains one of
     * these, whatever its case. A name is the field's own, so both
     * `password` and `user[password]` are matched by `password`.
     */
    protected neverTrimmedNames(): readonly string[]
    {
        return TrimStrings.DEFAULT_NEVER_TRIMMED_NAMES;
    }

    private static isNeverTrimmed(fieldName: string | null, neverTrimmedNameParts: readonly string[]): boolean
    {
        if (fieldName === null)
        {
            return false;
        }

        const lowerCaseName = fieldName.toLowerCase();

        return neverTrimmedNameParts.some((namePart) => lowerCaseName.includes(namePart));
    }
}
