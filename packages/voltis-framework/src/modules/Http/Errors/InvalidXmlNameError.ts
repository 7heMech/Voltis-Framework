/**
 * Thrown by `response.xml()` when a key of the object it was given cannot
 * be written as an XML element or attribute name. A key is written into
 * the markup as it stands, so a key such as `x><script>` would add
 * elements of its own to the document, which a browser runs as it renders
 * an XML response. The response is refused before its status, body or
 * headers change.
 *
 * An element or attribute name starts with a letter or `_`, and holds
 * only letters, digits, `-`, `.`, `_` and one `:` between a prefix and a
 * local name. `invalidName` is the key as given, without the `@_` prefix
 * of an attribute or the `?` of a processing instruction, cut to its first
 * characters when it is long, since it may have come from a visitor.
 *
 * This is a programmer error, not an HTTP-status response, so it extends
 * `Error` directly rather than `HttpException`: the default handler logs
 * it in full and answers with a generic 500.
 */
export class InvalidXmlNameError extends Error
{
    public static readonly displayName: string = "InvalidXmlNameError";

    /** The most characters of the name the error keeps. */
    private static readonly MOST_NAME_CHARACTERS_SHOWN: number = 100;

    public readonly code = "http-response-invalid-xml-name" as const;

    public readonly invalidName: string;

    public readonly isAttributeName: boolean;

    public constructor(invalidName: string, isAttributeName: boolean, options?: { cause?: unknown })
    {
        const shownName = InvalidXmlNameError.shortened(invalidName);
        const nameKind = isAttributeName ? "an attribute" : "an element";

        super(
            `response.xml() was given the key ${JSON.stringify(shownName)}, which is not a valid XML name, so it cannot ` +
            `be written as ${nameKind} name: written as it stands, it could add markup of its own to the document. ` +
            "An XML name starts with a letter or _, and holds only letters, digits, -, ., _ and one : between a prefix " +
            "and a local name. Rename the key, or carry what it holds as an element's text or an attribute's value.",
            options as ErrorOptions | undefined
        );
        this.name = "InvalidXmlNameError";
        this.invalidName = shownName;
        this.isAttributeName = isAttributeName;
    }

    /** The name, cut to its first characters by code point when it is longer, with an ellipsis to show it was cut. */
    private static shortened(invalidName: string): string
    {
        const codePoints = Array.from(invalidName);

        if (codePoints.length <= InvalidXmlNameError.MOST_NAME_CHARACTERS_SHOWN)
        {
            return invalidName;
        }

        return `${codePoints.slice(0, InvalidXmlNameError.MOST_NAME_CHARACTERS_SHOWN).join("")}…`;
    }
}
