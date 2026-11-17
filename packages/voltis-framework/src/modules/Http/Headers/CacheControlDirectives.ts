import type { CacheControlParsing } from "@voltis/modules/Http/Headers/Types/CacheControlParsing";
import type { CacheDirective } from "@voltis/modules/Http/Headers/Types/CacheDirective";

/**
 * The directives of a `Cache-Control` header value, read back from the
 * text a response carries (RFC 9111). `CacheControl` builds a value;
 * this class reads one, whoever wrote it: application code may have set
 * the header with `setHeader()`, in any spelling.
 *
 * Reading never throws. Names are matched without regard to case, a
 * quoted argument may hold commas, and several header lines joined by
 * commas read as one list. A value that does not follow the grammar is
 * `unreadable`, so a caller deciding whether a response may be stored
 * never acts on half of one.
 */
export class CacheControlDirectives
{
    public static readonly displayName: string = "CacheControlDirectives";

    /** RFC 9110 `token`: the characters a directive's name, or an unquoted argument, may hold. */
    private static readonly TOKEN_PATTERN: RegExp = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;

    /** A quoted argument: no quote inside it except one a backslash escapes. */
    private static readonly QUOTED_STRING_PATTERN: RegExp = /^"(?:[^"\\]|\\.)*"$/u;

    private constructor(private readonly directives: readonly CacheDirective[]) {}

    public static parse(headerValue: string): CacheControlParsing
    {
        const splitting = CacheControlDirectives.splitOutsideQuotes(headerValue);

        if (splitting.outcome === "unclosed-quote")
        {
            return { outcome: "unreadable" };
        }

        const directives: CacheDirective[] = [];

        for (const element of splitting.elements)
        {
            const text = element.trim();

            // An empty element, as in `public, , max-age=60`, is allowed
            // in a header list and carries nothing.
            if (text === "")
            {
                continue;
            }

            const reading = CacheControlDirectives.readDirective(text);

            if (reading.outcome === "malformed")
            {
                return { outcome: "unreadable" };
            }

            directives.push(reading.directive);
        }

        return { outcome: "parsed", directives: new CacheControlDirectives(directives) };
    }

    /** Whether `name` is present without an argument, as in `private`. */
    public hasUnqualified(name: string): boolean
    {
        return this.directives.some((directive) => directive.name === name && directive.argument === null);
    }

    /** Whether `name` is present in any form, with an argument or without. */
    public has(name: string): boolean
    {
        return this.directives.some((directive) => directive.name === name);
    }

    /** These directives without the ones `isRemoved` picks out. */
    public without(isRemoved: (directive: CacheDirective) => boolean): CacheControlDirectives
    {
        return new CacheControlDirectives(this.directives.filter((directive) => isRemoved(directive) === false));
    }

    /** These directives with `name`, written without an argument, placed first. */
    public startingWith(name: string): CacheControlDirectives
    {
        return new CacheControlDirectives([{ name: name, argument: null }, ...this.directives]);
    }

    public toHeaderValue(): string
    {
        return this.directives
            .map((directive) => directive.argument === null ? directive.name : `${directive.name}=${directive.argument}`)
            .join(", ");
    }

    /**
     * The value's comma-separated elements, where a comma inside a quoted
     * string separates nothing, or `unclosed-quote` when a quoted string is
     * never closed.
     */
    private static splitOutsideQuotes(
        headerValue: string
    ): { readonly outcome: "split"; readonly elements: readonly string[] } | { readonly outcome: "unclosed-quote" }
    {
        const elements: string[] = [];
        let currentElement = "";
        let isInsideQuotes = false;
        let isEscaped = false;

        for (const character of headerValue)
        {
            if (isEscaped)
            {
                currentElement += character;
                isEscaped = false;
            }
            else if (isInsideQuotes && character === "\\")
            {
                currentElement += character;
                isEscaped = true;
            }
            else if (character === "\"")
            {
                currentElement += character;
                isInsideQuotes = isInsideQuotes === false;
            }
            else if (character === "," && isInsideQuotes === false)
            {
                elements.push(currentElement);
                currentElement = "";
            }
            else
            {
                currentElement += character;
            }
        }

        if (isInsideQuotes)
        {
            return { outcome: "unclosed-quote" };
        }

        elements.push(currentElement);

        return { outcome: "split", elements: elements };
    }

    /** One element as a directive, or `malformed` when it is not `name` or `name=argument`. */
    private static readDirective(
        text: string
    ): { readonly outcome: "read"; readonly directive: CacheDirective } | { readonly outcome: "malformed" }
    {
        const separatorIndex = text.indexOf("=");
        const name = separatorIndex === -1 ? text : text.slice(0, separatorIndex);

        if (CacheControlDirectives.TOKEN_PATTERN.test(name) === false)
        {
            return { outcome: "malformed" };
        }

        if (separatorIndex === -1)
        {
            return { outcome: "read", directive: { name: name.toLowerCase(), argument: null } };
        }

        const argument = text.slice(separatorIndex + 1);

        if (CacheControlDirectives.QUOTED_STRING_PATTERN.test(argument) === false
            && CacheControlDirectives.TOKEN_PATTERN.test(argument) === false)
        {
            return { outcome: "malformed" };
        }

        return { outcome: "read", directive: { name: name.toLowerCase(), argument: argument } };
    }
}
