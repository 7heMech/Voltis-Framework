import { HashingConfigInvalidError } from "#voltis/modules/Hashing/Errors/HashingConfigInvalidError";
import { InvalidHashOptionError } from "#voltis/modules/Hashing/Errors/InvalidHashOptionError";
import type { PasswordHashOptions } from "#voltis/modules/Hashing/Types/PasswordHashOptions";

/**
 * Decides the text of a password that is hashed or checked: the
 * password normalised to Unicode NFKC, or the password exactly as it
 * was given.
 *
 * Unicode can write one visible text as different code points. `é` is
 * one code point from one keyboard and `e` followed by a combining
 * accent from another, and a full-width `Ａ` is another code point than
 * `A`. Hashed as given, the same password typed on two devices would be
 * two passwords. NFKC rewrites every such form into one, and leaves
 * ASCII text as it is. No character is removed: spaces and letter case
 * are kept.
 *
 * The `hashing.normalisePasswords` setting decides for every call, and
 * the `normalise` option of one call decides for that call, whatever
 * the setting says. Hashing and checking must make the same choice for
 * a password to verify, which is why both go through this one class.
 */
export class PasswordNormalisation
{
    public static readonly displayName: string = "PasswordNormalisation";

    /** What an app gets when `hashing.normalisePasswords` is left out. */
    public static readonly APPLIED_BY_DEFAULT: boolean = true;

    /** The Unicode normalisation form a password is rewritten into. */
    private static readonly UNICODE_FORM = "NFKC";

    private readonly isAppliedUnlessCallSaysOtherwise: boolean;

    private constructor(isAppliedUnlessCallSaysOtherwise: boolean)
    {
        this.isAppliedUnlessCallSaysOtherwise = isAppliedUnlessCallSaysOtherwise;
    }

    /**
     * Reads `hashing.normalisePasswords`. A setting that is left out
     * takes the default, and one that is present and not a boolean is
     * refused, since a value such as `"false"` would otherwise read as
     * on.
     */
    public static fromSetting(normalisePasswords: unknown): PasswordNormalisation
    {
        if (normalisePasswords === undefined)
        {
            return new PasswordNormalisation(PasswordNormalisation.APPLIED_BY_DEFAULT);
        }

        if (typeof normalisePasswords !== "boolean")
        {
            throw new HashingConfigInvalidError(
                "hashing.normalisePasswords",
                PasswordNormalisation.kindOf(normalisePasswords),
                "must be true or false",
                "true normalises every password to Unicode NFKC before it is hashed or checked, and false hashes and checks each one exactly as it was given."
            );
        }

        return new PasswordNormalisation(normalisePasswords);
    }

    /** The password rewritten into the one Unicode form every normalised password is hashed in. */
    public static normalise(password: string): string
    {
        return password.normalize(PasswordNormalisation.UNICODE_FORM);
    }

    /**
     * Whether one call normalises its password: as its own `normalise`
     * option says when it gives one, and as the setting says when it
     * does not. An option that is given and is not a boolean throws
     * `InvalidHashOptionError`.
     */
    public isAppliedTo(options: PasswordHashOptions | undefined): boolean
    {
        const requestedByCall: unknown = options?.normalise;

        if (requestedByCall === undefined)
        {
            return this.isAppliedUnlessCallSaysOtherwise;
        }

        if (typeof requestedByCall !== "boolean")
        {
            throw new InvalidHashOptionError(
                "normalise",
                "must be true or false when it is given",
                PasswordNormalisation.kindOf(requestedByCall)
            );
        }

        return requestedByCall;
    }

    /** The kind of a value as it reads in a sentence, never the value itself. */
    private static kindOf(value: unknown): string
    {
        if (value === null)
        {
            return "null";
        }
        else if (typeof value === "string")
        {
            return "text";
        }
        else if (Array.isArray(value))
        {
            return "an array";
        }
        else if (typeof value === "object")
        {
            return "an object";
        }

        return `a ${typeof value}`;
    }
}
