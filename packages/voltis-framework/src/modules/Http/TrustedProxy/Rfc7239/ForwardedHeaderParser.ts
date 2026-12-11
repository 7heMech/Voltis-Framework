import { ForwardedElement } from "#voltis/modules/Http/TrustedProxy/Rfc7239/ForwardedElement";
import { ParsedForwarded } from "#voltis/modules/Http/TrustedProxy/Rfc7239/ParsedForwarded";

/**
 * Parser for the RFC 7239 `Forwarded` header — the IETF standard that
 * supersedes the de-facto `X-Forwarded-*` family. Honoured only when
 * `config('http').useForwardedHeader` is enabled AND the direct peer is
 * a trusted proxy; the resolver enforces that gate, this class only
 * parses.
 *
 * Grammar (RFC 7239 §4):
 *
 *   Forwarded         = 1#forwarded-element
 *   forwarded-element = [ pair ] *( ";" [ pair ] )
 *   pair              = token "=" ( token / quoted-string )
 *
 * Elements are comma-separated and ordered with the FIRST element added
 * by the node closest to the client — the same orientation as
 * `X-Forwarded-For` (left = client). Parameter names (`for`, `proto`,
 * `host`, `by`) are case-insensitive.
 *
 * Every element comes back as its own {@link ForwardedElement}, values
 * intact: this class tokenises, and the resolver decides which element's
 * values to honour by walking them from the trusted peer inward. An
 * element that declares no recognised pair is kept as an empty element
 * rather than dropped — to the resolver it is a hop that names nothing,
 * which ends the verifiable chain, exactly as `for=unknown` does.
 *
 * Never throws: a malformed pair is skipped, mirroring the forgiving
 * normalisation the `X-Forwarded-*` path applies to bad hops. Commas and
 * semicolons inside a quoted-string (e.g. `for="[2001:db8::1]:443"`) are
 * respected by a quote-aware scan rather than a naive split.
 */
export class ForwardedHeaderParser
{
    public static parse(headerValue: string | null): ParsedForwarded
    {
        if (headerValue === null)
        {
            return new ParsedForwarded([]);
        }

        const elements = ForwardedHeaderParser.splitTopLevel(headerValue, ",").map((element) =>
        {
            const pairs = ForwardedHeaderParser.parseElement(element);

            return new ForwardedElement(
                ForwardedHeaderParser.declaredValue(pairs.get("for")),
                ForwardedHeaderParser.declaredValue(pairs.get("proto")),
                ForwardedHeaderParser.declaredValue(pairs.get("host"))
            );
        });

        return new ParsedForwarded(elements);
    }

    /** A parameter's value when the element declares it non-empty, else `null`. */
    private static declaredValue(value: string | undefined): string | null
    {
        return value !== undefined && value.length > 0 ? value : null;
    }

    private static parseElement(element: string): Map<string, string>
    {
        const pairs = new Map<string, string>();
        const segments = ForwardedHeaderParser.splitTopLevel(element, ";");

        for (const segment of segments)
        {
            const equalsIndex = segment.indexOf("=");

            if (equalsIndex === -1)
            {
                continue;
            }

            const key = segment.slice(0, equalsIndex).trim().toLowerCase();
            const rawValue = segment.slice(equalsIndex + 1).trim();

            if (key.length === 0)
            {
                continue;
            }

            // First occurrence of a parameter within an element wins;
            // RFC 7239 does not permit repeats, so a duplicate is ignored.
            if (pairs.has(key) === false)
            {
                pairs.set(key, ForwardedHeaderParser.unquote(rawValue));
            }
        }

        return pairs;
    }

    private static unquote(value: string): string
    {
        if (value.length < 2 || value.startsWith("\"") === false || value.endsWith("\"") === false)
        {
            return value;
        }

        const inner = value.slice(1, -1);
        let result = "";

        for (let index = 0; index < inner.length; index++)
        {
            const character = inner[index];

            // RFC 7230 quoted-pair: a backslash escapes the next character.
            if (character === "\\" && index + 1 < inner.length)
            {
                result += inner[index + 1];
                index++;
                continue;
            }

            result += character;
        }

        return result;
    }

    /**
     * Split on a single-character delimiter, ignoring delimiters that
     * appear inside a double-quoted string (with backslash escaping).
     * Empty segments are dropped.
     */
    private static splitTopLevel(value: string, delimiter: string): string[]
    {
        const segments: string[] = [];
        let current = "";
        let insideQuotes = false;

        for (let index = 0; index < value.length; index++)
        {
            const character = value[index];

            if (insideQuotes)
            {
                if (character === "\\" && index + 1 < value.length)
                {
                    current += character + value[index + 1];
                    index++;
                    continue;
                }

                if (character === "\"")
                {
                    insideQuotes = false;
                }

                current += character;
                continue;
            }

            if (character === "\"")
            {
                insideQuotes = true;
                current += character;
                continue;
            }

            if (character === delimiter)
            {
                const trimmed = current.trim();

                if (trimmed.length > 0)
                {
                    segments.push(trimmed);
                }

                current = "";
                continue;
            }

            current += character;
        }

        const trimmed = current.trim();

        if (trimmed.length > 0)
        {
            segments.push(trimmed);
        }

        return segments;
    }
}
