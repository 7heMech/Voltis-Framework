/**
 * Reads an attribute's value as a browser reads it: with its character
 * references turned back into the characters they stand for.
 *
 * The URL scheme guard needs this. What a view writes into an attribute
 * is HTML, and the browser decodes it before it reads the URL, so
 * `&#106;avascript:` and `java&Tab;script:` are both `javascript:` to
 * it. A URL is therefore judged in its decoded form, never as written.
 *
 * Numeric references are decoded exactly. Of the named ones, this class
 * knows those that stand for a character of ASCII, the only characters a
 * scheme can be spelt with. Any other named reference becomes
 * {@link UNKNOWN_REFERENCE}, which no scheme holds: the guard treats a
 * would-be scheme containing it as unreadable. A name with no ";" after
 * it is left as written. A browser does decode a few of those, but only
 * to "&", "<", ">", a quote, or a character outside ASCII, none of which
 * can be part of a scheme.
 */
export class CharacterReferenceDecoder
{
    /** Stands where a named reference this class does not know was written. */
    public static readonly UNKNOWN_REFERENCE: string = String.fromCharCode(0xFFFD);

    private static readonly REPLACEMENT_CHARACTER: string = String.fromCharCode(0xFFFD);

    private static readonly HIGHEST_CODE_POINT: number = 0x10FFFF;

    // "&#" and digits, "&#x" and hex digits, each with or without its ";",
    // or "&", a name and ";".
    private static readonly REFERENCE: RegExp = /&(?:#[xX]([0-9a-fA-F]+);?|#([0-9]+);?|([a-zA-Z][a-zA-Z0-9]*);)/g;

    private static readonly NAMED_REFERENCES: ReadonlyMap<string, string> = new Map<string, string>([
        ["amp", "&"],
        ["AMP", "&"],
        ["lt", "<"],
        ["LT", "<"],
        ["gt", ">"],
        ["GT", ">"],
        ["quot", "\""],
        ["QUOT", "\""],
        ["apos", "'"],
        ["Tab", String.fromCharCode(9)],
        ["NewLine", String.fromCharCode(10)],
        ["nbsp", String.fromCharCode(0xA0)],
        ["excl", "!"],
        ["num", "#"],
        ["percnt", "%"],
        ["plus", "+"],
        ["comma", ","],
        ["period", "."],
        ["sol", "/"],
        ["colon", ":"],
        ["semi", ";"],
        ["equals", "="],
        ["quest", "?"],
        ["commat", "@"],
        ["lowbar", "_"],
        // The one named reference that stands for letters of ASCII.
        ["fjlig", "fj"],
    ]);

    public static decode(attributeValue: string): string
    {
        return attributeValue.replace(
            CharacterReferenceDecoder.REFERENCE,
            CharacterReferenceDecoder.decodeReference
        );
    }

    private static decodeReference(
        reference: string,
        hexDigits: string | undefined,
        decimalDigits: string | undefined,
        name: string | undefined
    ): string
    {
        if (hexDigits !== undefined)
        {
            return CharacterReferenceDecoder.characterOf(Number.parseInt(hexDigits, 16));
        }
        else if (decimalDigits !== undefined)
        {
            return CharacterReferenceDecoder.characterOf(Number.parseInt(decimalDigits, 10));
        }
        else if (name !== undefined)
        {
            return CharacterReferenceDecoder.NAMED_REFERENCES.get(name) ?? CharacterReferenceDecoder.UNKNOWN_REFERENCE;
        }

        return reference;
    }

    /**
     * The character a numeric reference stands for. Zero, a surrogate
     * and a number past the last code point have no character of their
     * own, and a browser reads each as the replacement character.
     */
    private static characterOf(codePoint: number): string
    {
        const isSurrogate = codePoint >= 0xD800 && codePoint <= 0xDFFF;

        if (codePoint === 0 || isSurrogate || codePoint > CharacterReferenceDecoder.HIGHEST_CODE_POINT)
        {
            return CharacterReferenceDecoder.REPLACEMENT_CHARACTER;
        }

        return String.fromCodePoint(codePoint);
    }
}
