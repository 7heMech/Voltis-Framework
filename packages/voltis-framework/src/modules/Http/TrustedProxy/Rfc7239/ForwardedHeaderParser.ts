import { ParsedForwarded } from "@voltis/modules/Http/TrustedProxy/Rfc7239/ParsedForwarded";

/**
 * Parser for the RFC 7239 `Forwarded` header — the IETF standard that
 * supersedes the de-facto `X-Forwarded-*` family. Honoured only when
 * `config('http').trustForwardedHeader` is enabled AND the direct peer is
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
 * Never throws: a malformed element or pair is skipped, mirroring the
 * forgiving normalisation the `X-Forwarded-*` path applies to bad hops.
 * Commas and semicolons inside a quoted-string (e.g.
 * `for="[2001:db8::1]:443"`) are respected by a quote-aware scan rather
 * than a naive split.
 */
export class ForwardedHeaderParser
{
    public static parse(headerValue: string | null): ParsedForwarded
    {
        if (headerValue === null)
        {
            return new ParsedForwarded([], null, null);
        }

        const elements = ForwardedHeaderParser.splitTopLevel(headerValue, ",");
        const forNodes: string[] = [];
        let proto: string | null = null;
        let host: string | null = null;

        for (const element of elements)
        {
            const pairs = ForwardedHeaderParser.parseElement(element);

            const forValue = pairs.get("for");

            if (forValue !== undefined && forValue.length > 0)
            {
                forNodes.push(forValue);
            }

            // proto / host come from the client-most (first) element that
            // declares them — matching X-Forwarded-Proto / -Host leftmost
            // semantics.
            if (proto === null)
            {
                const protoValue = pairs.get("proto");

                if (protoValue !== undefined && protoValue.length > 0)
                {
                    proto = protoValue;
                }
            }

            if (host === null)
            {
                const hostValue = pairs.get("host");

                if (hostValue !== undefined && hostValue.length > 0)
                {
                    host = hostValue;
                }
            }
        }

        return new ParsedForwarded(forNodes, proto, host);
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
