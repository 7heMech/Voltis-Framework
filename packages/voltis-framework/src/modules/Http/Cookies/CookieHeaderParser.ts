/**
 * Parses the inbound request `Cookie` header — a single header of
 * `name=value; name2=value2` pairs — into a name → value map.
 *
 * Inbound cookies carry no attributes (the browser sends only names and
 * values), so this is far simpler than the outbound serializer. It wraps
 * Bun's `CookieMap`, which URL-decodes values but keeps names verbatim —
 * matching the serializer, which never encodes names, so a name
 * round-trips unchanged. `CookieMap` is also tolerant of malformed pairs
 * (it silently drops a pair with no `=`, an empty name, etc.), and keeps
 * a malformed percent-escape in a value as it was written. The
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

    /**
     * How many pairs in the raw `Cookie` header carry `name`. A browser
     * sends two when cookies of one name were set for different paths or
     * domains, which is how another host on the same site plants a value
     * beside the application's own. `parse()` keeps only the first, so a
     * caller that must not act on a planted value asks here first.
     *
     * Names are compared as written: the parser never decodes a name.
     */
    public static countNamed(cookieHeader: string | null, name: string): number
    {
        if (cookieHeader === null || cookieHeader.length === 0)
        {
            return 0;
        }

        let pairsWithName = 0;

        for (const pair of cookieHeader.split(";"))
        {
            const separatorIndex = pair.indexOf("=");

            if (separatorIndex !== -1 && pair.slice(0, separatorIndex).trim() === name)
            {
                pairsWithName += 1;
            }
        }

        return pairsWithName;
    }
}
