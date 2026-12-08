import type { SecretFieldNames } from "@voltis/modules/Logging/Masking/SecretFieldNames";

/**
 * Replaces the secrets written inside a piece of text: a log message, an
 * error's message, or any string a record's context holds. A secret can
 * sit in text where no field name says so, such as an address an HTTP
 * client's error quotes, or the raw request it kept as one string.
 *
 * What is replaced, each with {@link SecretTextMasker.HIDDEN_VALUE}:
 *
 * - the password in an address: `scheme://user:password@host`, which
 *   covers a connection string such as `postgres://app:password@db`;
 * - the value of a `name=value` pair whose name is a secret field name,
 *   at the start of the text or after `?`, `&`, `;` or white space: a
 *   query parameter (`?api_key=…`), a form body, or a setting in a
 *   connection string (`Password=…;`). A name written with percent
 *   escapes is judged as the name it stands for, and a name in brackets
 *   (`user[password]`) by its last part as well;
 * - the value of a `"name": value` pair in JSON text whose name is a
 *   secret field name, when the value is a string, a number, `true` or
 *   `false`. A value that is an object or a list is left as it is, and
 *   each pair inside it is judged by its own name;
 * - what follows `Authorization:`, `Proxy-Authorization:`, `Cookie:` or
 *   `Set-Cookie:`, up to the end of its line;
 * - the credential after `Bearer` or `Basic`, unless it is an ordinary
 *   word (letters only, none in upper case after the first, and no
 *   longer than a word is), so `Basic authentication failed` is left as
 *   it is.
 *
 * The field names are the ones `logging.masking.fields` declares. The
 * header names and the two credential schemes are fixed.
 *
 * Every pattern reads its text in one pass, with no nested repetition and
 * a bound on each name it reads, so a long string holding no secret costs
 * time in proportion to its length.
 */
export class SecretTextMasker
{
    public static readonly displayName: string = "SecretTextMasker";

    /** What a hidden value is replaced with. */
    public static readonly HIDDEN_VALUE: string = "[hidden]";

    /** `://user:` and then the password, where an `@` follows it. */
    private static readonly ADDRESS_PASSWORD_PATTERN: RegExp = /(:\/\/[^\s/:@?#]*:)([^\s/@?#]+)(?=@)/g;

    /** A quoted name, a colon, and a quoted value or a bare one (a number, `true`, `false`, `null`), never an object or a list. */
    private static readonly JSON_PAIR_PATTERN: RegExp = /"((?:[^"\\]|\\.){1,256})"(\s*:\s*)("(?:[^"\\]|\\.)*"|[^\s,}\]"{[]+)/g;

    /** A `name=value` pair after a boundary; the value may be quoted, and otherwise ends at `&`, `;`, `#` or white space. */
    private static readonly NAMED_PAIR_PATTERN: RegExp = /(^|[?&;\s])([^=&;#?\s]{1,256})=("[^"\r\n]*"|'[^'\r\n]*'|[^&;#\s]*)/g;

    /** A credential header's name, where it is not the end of a longer name, and the rest of its line. */
    private static readonly CREDENTIAL_HEADER_PATTERN: RegExp = /(^|[^\w-])(proxy-authorization|authorization|set-cookie|cookie)(\s*:\s*)([^\r\n]+)/gi;

    /** `Bearer` or `Basic` and the credential after it, in the characters a credential is written with. */
    private static readonly CREDENTIAL_SCHEME_PATTERN: RegExp = /\b(Bearer|Basic)(\s+)([A-Za-z0-9._~+/=-]+)/gi;

    /** An ordinary word: letters only, none in upper case after the first, and at most twenty of them. */
    private static readonly ORDINARY_WORD_PATTERN: RegExp = /^[A-Za-z][a-z]{0,19}$/;

    /** The last bracketed part of a parameter's name, such as `password` in `user[password]`. */
    private static readonly LAST_BRACKETED_PART_PATTERN: RegExp = /\[([^[\]]*)\]$/;

    public constructor(private readonly secretFieldNames: SecretFieldNames)
    {
    }

    /** `text` with every secret written inside it replaced. Text holding none is returned unchanged. */
    public mask(text: string): string
    {
        let maskedText = text;

        if (maskedText.includes("://"))
        {
            maskedText = maskedText.replace(
                SecretTextMasker.ADDRESS_PASSWORD_PATTERN,
                `$1${SecretTextMasker.HIDDEN_VALUE}`
            );
        }

        if (this.secretFieldNames.namesNothing === false)
        {
            maskedText = this.maskNamedValues(maskedText);
        }

        if (maskedText.includes(":"))
        {
            maskedText = maskedText.replace(
                SecretTextMasker.CREDENTIAL_HEADER_PATTERN,
                `$1$2$3${SecretTextMasker.HIDDEN_VALUE}`
            );
        }

        return maskedText.replace(SecretTextMasker.CREDENTIAL_SCHEME_PATTERN, SecretTextMasker.hideCredential);
    }

    /** The JSON pairs and the `name=value` pairs of `text`, each with its value replaced when its name is secret. */
    private maskNamedValues(text: string): string
    {
        let maskedText = text;

        if (maskedText.includes("\""))
        {
            maskedText = maskedText.replace(
                SecretTextMasker.JSON_PAIR_PATTERN,
                (pair: string, name: string, separator: string, value: string) => {
                    const holdsSecret = value !== "null" && this.secretFieldNames.isSecret(name);

                    return holdsSecret ? `"${name}"${separator}"${SecretTextMasker.HIDDEN_VALUE}"` : pair;
                }
            );
        }

        if (maskedText.includes("="))
        {
            maskedText = maskedText.replace(
                SecretTextMasker.NAMED_PAIR_PATTERN,
                (pair: string, boundary: string, name: string, value: string) => {
                    const holdsSecret = value !== "" && this.isSecretParameterName(name);

                    return holdsSecret ? `${boundary}${name}=${SecretTextMasker.HIDDEN_VALUE}` : pair;
                }
            );
        }

        return maskedText;
    }

    /**
     * Whether a `name=value` pair's name is a secret field name: the name
     * as a query parser reads it, or the last bracketed part of it.
     */
    private isSecretParameterName(writtenName: string): boolean
    {
        const readName = SecretTextMasker.decodeParameterName(writtenName);

        if (this.secretFieldNames.isSecret(readName))
        {
            return true;
        }

        const lastBracketedPart = SecretTextMasker.LAST_BRACKETED_PART_PATTERN.exec(readName);

        return lastBracketedPart !== null && this.secretFieldNames.isSecret(lastBracketedPart[1] ?? "");
    }

    /**
     * A parameter's name with its percent escapes decoded, so `%74oken`
     * is judged as `token`. A name whose escapes cannot be decoded is
     * judged as it was written.
     */
    private static decodeParameterName(writtenName: string): string
    {
        try
        {
            return decodeURIComponent(writtenName.replaceAll("+", " "));
        }
        catch (decodeError)
        {
            // `decodeURIComponent` throws `URIError` for a malformed escape
            // and nothing else. Such a name is judged by the text it was
            // written as.
            if (decodeError instanceof URIError)
            {
                return writtenName;
            }

            throw decodeError;
        }
    }

    private static hideCredential(match: string, scheme: string, gap: string, credential: string): string
    {
        if (SecretTextMasker.ORDINARY_WORD_PATTERN.test(credential))
        {
            return match;
        }

        return `${scheme}${gap}${SecretTextMasker.HIDDEN_VALUE}`;
    }
}
