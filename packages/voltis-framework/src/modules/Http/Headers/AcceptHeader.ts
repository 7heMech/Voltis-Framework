import { AcceptHeaderParser } from "#voltis/modules/Http/Headers/AcceptHeaderParser";
import { MediaType } from "#voltis/modules/Http/Enums/MediaType";

interface MediaRange
{
    readonly type: string;
    readonly subtype: string;
    readonly quality: number;
    readonly specificity: number;
    readonly sourceIndex: number;
}

interface SplitMediaType
{
    readonly type: string;
    readonly subtype: string;
}

/**
 * Immutable, parsed `Accept` header — the content-negotiation engine.
 *
 * Holds the request's media ranges pre-sorted by descending quality, then
 * descending specificity (exact `a/b`, then subtype-wildcard `a/*`, then
 * bare wildcard), then source order. Exposes
 * RFC-9110 §12.5.1 negotiation: {@link quality}, {@link accepts},
 * {@link prefers}, plus the family predicates and {@link rankOf}.
 *
 * Built via {@link AcceptHeader.parse}. An absent/empty header, or one that
 * parses to a single bare wildcard *with positive quality*, is **indifferent**
 * (`isIndifferent === true`): the client expressed no real preference, which
 * `prefers` and `wantsJson` treat specially (the server's own ordering wins,
 * and the JSON-vs-HTML default defers to whether the request looks like an XHR
 * call). An explicit full wildcard carrying `q=0` ("accept nothing") is
 * deliberately NOT indifferent — it matches no offered type, so `prefers`
 * returns null and negotiation yields a 406.
 *
 * Structured-suffix support (`+json` / `+xml`) is handled in {@link matches}:
 * a generic family base (`application/json`, `application/xml`) is compatible
 * with any same-type `+suffix` member of that family in **both** directions,
 * but two distinct vendor suffixes are not interchangeable.
 */
export class AcceptHeader
{
    private readonly ranges: readonly MediaRange[];
    public readonly isIndifferent: boolean;

    private constructor(ranges: readonly MediaRange[], isIndifferent: boolean)
    {
        this.ranges = ranges;
        this.isIndifferent = isIndifferent;
    }

    public static parse(rawHeader: string | null): AcceptHeader
    {
        if (rawHeader === null || rawHeader.trim().length === 0)
        {
            // Absent/empty Accept means "accept anything" (RFC 9110 §12.5.1).
            // Indifferent → the JSON-vs-HTML default defers to the XHR signal.
            return new AcceptHeader([AcceptHeader.fullWildcardRange()], true);
        }

        const parsed = new AcceptHeaderParser(rawHeader).parse();

        if (parsed.ranges.length === 0)
        {
            // The client sent a header but every range was unusable. Treat it
            // as "accept anything" for matching, but NOT indifferent — the
            // client did try to express something, so it should not get the
            // XHR-style default treatment.
            return new AcceptHeader([AcceptHeader.fullWildcardRange()], false);
        }

        const ranges = parsed.ranges.map((range, index): MediaRange => ({
            type: range.type,
            subtype: range.subtype,
            quality: range.quality,
            specificity: AcceptHeader.specificityOf(range.type, range.subtype),
            sourceIndex: index,
        }));

        const sorted = [...ranges].sort(AcceptHeader.compareRanges);

        // A lone full wildcard means "no preference" — UNLESS it carries q=0,
        // which is RFC 9110 §12.5.1's way of saying "accept nothing". The
        // quality guard keeps `*/*;q=0` out of the indifferent shortcut, so
        // `prefers()` returns null (→ 406) instead of handing back the first
        // offered type the client explicitly refused.
        const isIndifferent = sorted.length === 1
            && sorted[0]!.type === "*"
            && sorted[0]!.subtype === "*"
            && sorted[0]!.quality > 0;

        return new AcceptHeader(sorted, isIndifferent);
    }

    /**
     * The quality the client assigns to a concrete media type (0 means "not
     * acceptable"). Selects the **most specific** matching range's quality,
     * not merely the highest, so a specific `q=0` correctly vetoes a broader
     * positive wildcard (a wildcard Accept that also pins `application/json;q=0` → JSON is 0).
     */
    public quality(offeredType: string): number
    {
        const offered = AcceptHeader.splitMediaType(offeredType);
        let bestSpecificity = -1;
        let bestQuality = 0;

        for (const range of this.ranges)
        {
            if (this.matches(range, offered) && range.specificity > bestSpecificity)
            {
                bestSpecificity = range.specificity;
                bestQuality = range.quality;
            }
        }

        return bestSpecificity === -1 ? 0 : bestQuality;
    }

    public accepts(offeredType: string): boolean
    {
        return this.quality(offeredType) > 0;
    }

    /**
     * Of the media types the server can produce, return the one the client
     * most prefers (in the caller's spelling), or `null` when the client
     * accepts none. Ties resolve to the earlier-offered type. An indifferent
     * client gets the first offered type — the server's own ordering is its
     * preference.
     */
    public prefers(offered: readonly string[]): string | null
    {
        if (offered.length === 0)
        {
            return null;
        }

        if (this.isIndifferent)
        {
            return offered[0]!;
        }

        let best: string | null = null;
        let bestQuality = 0;

        for (const candidate of offered)
        {
            const candidateQuality = this.quality(candidate);

            if (candidateQuality > bestQuality)
            {
                bestQuality = candidateQuality;
                best = candidate;
            }
        }

        return bestQuality > 0 ? best : null;
    }

    /**
     * The index, in the sorted range list, of the best (first) range that
     * matches the offered type — or `+Infinity` if none match. A lower rank
     * means more preferred. Used by `wantsJson` to order JSON against HTML;
     * acceptability (the `q=0` veto) is decided separately by the family
     * predicates, so callers pair `rankOf` comparisons with `acceptsX()`.
     */
    public rankOf(offeredType: string): number
    {
        const offered = AcceptHeader.splitMediaType(offeredType);

        for (let index = 0; index < this.ranges.length; index += 1)
        {
            if (this.matches(this.ranges[index]!, offered))
            {
                return index;
            }
        }

        return Number.POSITIVE_INFINITY;
    }

    /**
     * Whether the client accepts `mediaType` by naming it in the header,
     * with a quality above zero. Unlike {@link accepts}, a wildcard that
     * covers the type, such as `text/*` or the full wildcard, does not
     * count, so this tells a client that asked for the type apart from
     * one that accepts anything.
     */
    public explicitlyAccepts(mediaType: string): boolean
    {
        const named = AcceptHeader.splitMediaType(mediaType);

        return this.ranges.some((range) =>
        {
            return range.type === named.type && range.subtype === named.subtype && range.quality > 0;
        });
    }

    public acceptsJson(): boolean
    {
        return this.accepts(MediaType.Json);
    }

    public acceptsHtml(): boolean
    {
        return this.accepts(MediaType.Html);
    }

    public acceptsXml(): boolean
    {
        // `application/xml` and `text/xml` differ by top-level type, so the
        // family check probes both — the one place we union across types.
        return this.accepts(MediaType.Xml) || this.accepts(MediaType.XmlText);
    }

    private matches(range: MediaRange, offered: SplitMediaType): boolean
    {
        // 1. Full wildcard `*/*` — matches everything (subtype is `*` by
        //    construction, since `*/concrete` is normalised away in parsing).
        if (range.type === "*")
        {
            return true;
        }

        // 2. Subtype wildcard `type/*` — type must match.
        if (range.subtype === "*")
        {
            return range.type === offered.type;
        }

        // 3. Exact match.
        if (range.type === offered.type && range.subtype === offered.subtype)
        {
            return true;
        }

        // 4. Structured-suffix compatibility (`+json` / `+xml`), same type
        //    only, and only when one side is the generic family base.
        if (range.type !== offered.type)
        {
            return false;
        }

        const rangeFamily = AcceptHeader.familyOf(range.subtype);
        const offeredFamily = AcceptHeader.familyOf(offered.subtype);

        if (rangeFamily !== offeredFamily)
        {
            return false;
        }

        if (rangeFamily !== "json" && rangeFamily !== "xml")
        {
            return false;
        }

        return range.subtype === rangeFamily || offered.subtype === offeredFamily;
    }

    private static familyOf(subtype: string): string
    {
        const plusIndex = subtype.lastIndexOf("+");

        return plusIndex === -1 ? subtype : subtype.slice(plusIndex + 1);
    }

    private static splitMediaType(mediaType: string): SplitMediaType
    {
        const normalised = mediaType.toLowerCase().trim();
        const semicolonIndex = normalised.indexOf(";");
        const base = semicolonIndex === -1 ? normalised : normalised.slice(0, semicolonIndex).trim();
        const slashIndex = base.indexOf("/");

        if (slashIndex === -1)
        {
            return { type: base, subtype: "" };
        }

        return { type: base.slice(0, slashIndex), subtype: base.slice(slashIndex + 1) };
    }

    private static specificityOf(type: string, subtype: string): number
    {
        if (type === "*")
        {
            return 0;
        }

        if (subtype === "*")
        {
            return 1;
        }

        return 2;
    }

    private static compareRanges(first: MediaRange, second: MediaRange): number
    {
        if (second.quality !== first.quality)
        {
            return second.quality - first.quality;
        }

        if (second.specificity !== first.specificity)
        {
            return second.specificity - first.specificity;
        }

        return first.sourceIndex - second.sourceIndex;
    }

    private static fullWildcardRange(): MediaRange
    {
        return { type: "*", subtype: "*", quality: 1, specificity: 0, sourceIndex: 0 };
    }
}
