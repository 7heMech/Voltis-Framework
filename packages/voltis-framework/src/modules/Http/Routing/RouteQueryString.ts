/**
 * Serialises query-string key/value pairs into a single canonical form:
 * sorted by key, each side `encodeURIComponent`-escaped, joined with `&`.
 *
 * It is the single serialiser shared by URL generation (the materialiser's
 * leftover params) and signed-URL verification (the incoming request's query).
 * Routing both directions through it is what guarantees the signed canonical
 * string is byte-identical at sign time and verify time — the property the HMAC
 * depends on. `URLSearchParams.toString()` is deliberately NOT used: it encodes
 * spaces as `+` rather than `%20`, which would break that symmetry.
 */
export class RouteQueryString
{
    public static fromEntries(entries: Iterable<readonly [string, string]>): string
    {
        const sortedEntries = Array.from(entries).sort((left, right) => {

            // Key sorts before the other, so order left first.
            if (left[0] < right[0])
            {
                return -1;
            }

            // Key sorts after the other, so order left last.
            if (left[0] > right[0])
            {
                return 1;
            }

            // Keys are equal, so leave their relative order unchanged.
            return 0;
        });

        return sortedEntries
            .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
            .join("&");
    }
}
