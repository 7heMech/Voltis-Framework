import type { InputTransform } from "#voltis/modules/Http/Inputs/Transforms/InputTransform";
import { StringLeafWalker } from "#voltis/modules/Utilities/StringLeafWalker/StringLeafWalker";

/**
 * Built-in input transform: trims leading and trailing whitespace from
 * every string value in the parsed request input. Declared before
 * `ConvertEmptyStringsToNull` in the default kernel list so a
 * whitespace-only field (`"   "`) collapses to `""` and is then
 * converted to `null`.
 *
 * A field whose name contains `password`, whatever its case, is left as
 * it was typed, with everything nested under it: a password is hashed
 * exactly as the visitor entered it, and trimming it here would change
 * it on the web and nowhere else. A name is judged at every depth, as
 * the session judges what it never flashes, so `password`,
 * `user[password]` and both fields of `password[current]` and
 * `password[new]` are left alone. Each field's name is judged once, as
 * the walk reaches it, however many strings it holds. To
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

        const trimLeaf = (leaf: string): string =>
        {
            return leaf.trim();
        };

        const isNeverTrimmed = (fieldName: string): boolean =>
        {
            return TrimStrings.namesNeverTrimmedField(fieldName, neverTrimmedNameParts);
        };

        return StringLeafWalker.walk(input, trimLeaf, { skipProperty: isNeverTrimmed });
    }

    /**
     * A string is left untrimmed when the name of its field, or of any
     * field it is nested under, contains one of these, whatever its case.
     */
    protected neverTrimmedNames(): readonly string[]
    {
        return TrimStrings.DEFAULT_NEVER_TRIMMED_NAMES;
    }

    /** Whether `fieldName` contains one of `neverTrimmedNameParts`, whatever its case. */
    private static namesNeverTrimmedField(fieldName: string, neverTrimmedNameParts: readonly string[]): boolean
    {
        const lowerCaseName = fieldName.toLowerCase();

        return neverTrimmedNameParts.some((namePart) => lowerCaseName.includes(namePart));
    }
}
