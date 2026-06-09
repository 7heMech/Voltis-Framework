/**
 * Immutable value object for the `Vary` response header.
 *
 * Owns the accumulation rules so that contributions from different parts of
 * the stack (CORS `Origin`, content negotiation `Accept`, future compression
 * `Accept-Encoding`) merge into one canonical header instead of overwriting
 * one another:
 *
 *  - Header names are compared case-insensitively and de-duplicated; the
 *    first-seen casing is preserved on output.
 *  - Insertion order is preserved.
 *  - `*` is the nuclear option: once present it overrides every named header
 *    (a shared cache must treat the response as uncacheable), so the value
 *    collapses to a bare `*` and stays there — subsequent additions cannot
 *    clear it.
 *  - An empty set serialises to `null`, signalling the caller to omit the
 *    header entirely rather than emit a blank `Vary:`.
 *
 * `Vary` field-names are case-insensitive on the wire (RFC 9110 §12.5.5), so
 * preserving first-seen casing is cosmetic — caches compare them
 * case-insensitively regardless.
 */
export class VaryHeader
{
    private static readonly WILDCARD: string = "*";

    private readonly headerNames: readonly string[];
    private readonly wildcard: boolean;

    private constructor(headerNames: readonly string[], wildcard: boolean)
    {
        this.headerNames = headerNames;
        this.wildcard = wildcard;
    }

    /**
     * Parse a raw `Vary` header value (or `null` when the header is absent)
     * into a VaryHeader. Splits on commas and applies the same trimming,
     * de-duplication, and `*`-override rules as {@link add}.
     */
    public static parse(rawValue: string | null): VaryHeader
    {
        if (rawValue === null)
        {
            return new VaryHeader([], false);
        }

        return new VaryHeader([], false).add(...rawValue.split(","));
    }

    /**
     * Return a new VaryHeader with the given header names merged in. Names are
     * trimmed; empty or whitespace-only names are ignored. A `*` among them
     * makes the result a wildcard (dropping any named headers); once wildcard,
     * further names are ignored.
     */
    public add(...headerNames: string[]): VaryHeader
    {
        if (this.wildcard)
        {
            return this;
        }

        const mergedNames = new Map<string, string>();

        for (const existingName of this.headerNames)
        {
            mergedNames.set(existingName.toLowerCase(), existingName);
        }

        for (const headerName of headerNames)
        {
            const trimmedName = headerName.trim();

            if (trimmedName.length === 0)
            {
                continue;
            }

            if (trimmedName === VaryHeader.WILDCARD)
            {
                return new VaryHeader([], true);
            }

            const lowerCaseName = trimmedName.toLowerCase();

            if (mergedNames.has(lowerCaseName))
            {
                continue;
            }

            mergedNames.set(lowerCaseName, trimmedName);
        }

        return new VaryHeader([...mergedNames.values()], false);
    }

    /**
     * Serialise to a single canonical header value: `*` when wildcard, the
     * comma-joined names otherwise, or `null` when empty (the caller omits the
     * header rather than emitting a blank `Vary:`).
     */
    public toHeaderValue(): string | null
    {
        if (this.wildcard)
        {
            return VaryHeader.WILDCARD;
        }

        if (this.headerNames.length === 0)
        {
            return null;
        }

        return this.headerNames.join(", ");
    }

    /**
     * The accumulated header names: `["*"]` when wildcard, the names in
     * insertion order otherwise, or `[]` when empty. A fresh array on every
     * call — the internal state is never leaked.
     */
    public toArray(): readonly string[]
    {
        if (this.wildcard)
        {
            return [VaryHeader.WILDCARD];
        }

        return [...this.headerNames];
    }
}
