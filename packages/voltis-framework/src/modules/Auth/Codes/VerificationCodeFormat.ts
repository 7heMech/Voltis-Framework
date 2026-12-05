import { Hasher } from "@voltis/modules/Hashing/Hasher";

/**
 * The shape of an email verification code: how one is made, how it is
 * shown, and how what a person typed is read back.
 *
 * - **Eight characters from an alphabet with no look-alikes.** It
 *   leaves out `0` and `O`, and `1`, `I` and `L`, so a code read off
 *   one screen and typed on another cannot be misread.
 * - **Made from secure random numbers,** each character drawn with
 *   equal chance.
 * - **Shown as two groups of four,** such as `K7QM-4XTP`.
 * - **Read in any letter case, with or without the hyphen or spaces,**
 *   since a person copies it by hand.
 */
export class VerificationCodeFormat
{
    public static readonly displayName: string = "VerificationCodeFormat";

    /** The 31 characters a code is made of. */
    public static readonly ALPHABET: string = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

    public static readonly CODE_LENGTH: number = 8;

    private static readonly GROUP_LENGTH: number = 4;

    /** What a person may type between a code's characters. */
    private static readonly SEPARATORS_PATTERN: RegExp = /[\s-]/gu;

    /** A lower-case ASCII letter, the only kind a typed code has put in capitals. */
    private static readonly LOWER_CASE_ASCII_LETTER_PATTERN: RegExp = /[a-z]/gu;

    /** A new code, as its eight characters with no separator. */
    public static generate(): string
    {
        let code = "";

        for (let position = 0; position < VerificationCodeFormat.CODE_LENGTH; position += 1)
        {
            code += VerificationCodeFormat.ALPHABET.charAt(Hasher.randomInt(0, VerificationCodeFormat.ALPHABET.length));
        }

        return code;
    }

    /** A code as an email shows it: two groups of four with a hyphen between. */
    public static formatForDisplay(code: string): string
    {
        return `${code.slice(0, VerificationCodeFormat.GROUP_LENGTH)}-${code.slice(VerificationCodeFormat.GROUP_LENGTH)}`;
    }

    /**
     * What a person typed, as a code's eight characters, or `null` when
     * it cannot be a code: a value that is not text, or text that is
     * not eight characters of the alphabet once its hyphens and spaces
     * are removed.
     */
    public static readTyped(typedCode: unknown): string | null
    {
        if (typeof typedCode !== "string")
        {
            return null;
        }

        // Only ASCII letters are put in capitals: full Unicode case mapping
        // turns some characters outside the alphabet into letters of it,
        // such as a sharp s into SS, which would then pass the check below.
        const characters = typedCode
            .replace(VerificationCodeFormat.SEPARATORS_PATTERN, "")
            .replace(VerificationCodeFormat.LOWER_CASE_ASCII_LETTER_PATTERN, (letter) => letter.toUpperCase());

        if (characters.length !== VerificationCodeFormat.CODE_LENGTH)
        {
            return null;
        }

        for (const character of characters)
        {
            if (VerificationCodeFormat.ALPHABET.includes(character) === false)
            {
                return null;
            }
        }

        return characters;
    }
}
