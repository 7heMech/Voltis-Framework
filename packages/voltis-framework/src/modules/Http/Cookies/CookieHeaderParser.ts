/**
 * Parses the inbound request `Cookie` header — a single header of
 * `name=value; name2=value2` pairs — into a name → value map.
 *
 * Inbound cookies carry no attributes (the browser sends only names and
 * values), so this is far simpler than the outbound serializer. It wraps
 * Bun's `CookieMap`, which URL-decodes values but keeps names verbatim —
 * matching the serializer, which never encodes names, so a name
 * round-trips unchanged. `CookieMap` is also tolerant of malformed pairs
 * (it silently drops a pair with no `=`, an empty name, etc.). The
 * tolerance is the contract: a broken `Cookie` header must drop the bad
 * pairs, never throw and 500 the request — so even an unexpected throw
 * from the underlying parser collapses to "no cookies", never an error.
 *
 * Duplicate names resolve first-wins, matching `CookieMap.get`.
 *
 * Stateless — a pure function from the raw header to an immutable map.
 */
export class CookieHeaderParser
{
    public static readonly displayName: string = "CookieHeaderParser";

    public static parse(cookieHeader: string | null): ReadonlyMap<string, string>
    {
        const cookies = new Map<string, string>();

        if (cookieHeader === null || cookieHeader.length === 0)
        {
            return cookies;
        }

        try
        {
            const parsed = new Bun.CookieMap(cookieHeader);

            for (const [name, value] of parsed)
            {
                if (cookies.has(name) === false)
                {
                    cookies.set(name, value);
                }
            }
        }
        catch
        {
            // A malformed Cookie header must never throw — inbound cookies are
            // best-effort. Drop everything and treat the request as cookieless
            // rather than surfacing a 500.
            return new Map<string, string>();
        }

        return cookies;
    }
}
