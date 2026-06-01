import { ContentTypeHeaderParser } from "@voltis/modules/Http/Headers/ContentTypeHeaderParser";

export interface ParsedMediaRange
{
    type: string;
    subtype: string;
    quality: number;
    parameters: Map<string, string>;
}

export interface ParsedAcceptHeader
{
    ranges: ParsedMediaRange[];
}

/**
 * Parses a raw `Accept` header into its media ranges with quality factors,
 * mirroring the {@link ContentTypeHeaderParser} pattern (single-use, stateful,
 * consumed via {@link parse}). Callers should prefer the `AcceptHeader` value
 * object which wraps this and exposes the negotiation API.
 *
 * The header is split into ranges on top-level commas (commas inside quoted
 * parameter values are not split). Each range's media type and parameters are
 * parsed by reusing `ContentTypeHeaderParser` — so the quoted-string and
 * backslash-escape rules are handled in exactly one place. The `q` parameter
 * is extracted and normalised; everything else is kept for fidelity but unused
 * by matching.
 *
 * Malformed ranges (no `/`) are skipped rather than throwing — one bad entry
 * must not poison an otherwise-usable header.
 */
export class AcceptHeaderParser
{
    private readonly source: string;

    public constructor(source: string)
    {
        this.source = source;
    }

    public parse(): ParsedAcceptHeader
    {
        const ranges: ParsedMediaRange[] = [];

        for (const segment of this.splitTopLevelCommas())
        {
            const range = this.parseRange(segment);

            if (range !== null)
            {
                ranges.push(range);
            }
        }

        return { ranges: ranges };
    }

    private splitTopLevelCommas(): string[]
    {
        const segments: string[] = [];
        let current = "";
        let insideQuotes = false;

        for (let index = 0; index < this.source.length; index += 1)
        {
            const character = this.source[index]!;

            if (character === "\\" && insideQuotes)
            {
                current += character + (this.source[index + 1] ?? "");
                index += 1;
                continue;
            }

            if (character === "\"")
            {
                insideQuotes = !insideQuotes;
                current += character;
                continue;
            }

            if (character === "," && !insideQuotes)
            {
                segments.push(current);
                current = "";
                continue;
            }

            current += character;
        }

        if (current.length > 0)
        {
            segments.push(current);
        }

        return segments;
    }

    private parseRange(segment: string): ParsedMediaRange | null
    {
        const trimmed = segment.trim();

        if (trimmed.length === 0)
        {
            return null;
        }

        const parsed = new ContentTypeHeaderParser(trimmed).parse();
        const slashIndex = parsed.mediaType.indexOf("/");

        if (slashIndex === -1)
        {
            // A range with no `/` (e.g. a stray token) is malformed — skip it.
            return null;
        }

        const type = parsed.mediaType.slice(0, slashIndex);
        let subtype = parsed.mediaType.slice(slashIndex + 1);

        if (type.length === 0 || subtype.length === 0)
        {
            return null;
        }

        if (type === "*" && subtype !== "*")
        {
            // `*/json` is illegal (wildcard type cannot carry a concrete
            // subtype). Normalise defensively to the full wildcard.
            subtype = "*";
        }

        return {
            type: type,
            subtype: subtype,
            quality: this.extractQuality(parsed.parameters),
            parameters: parsed.parameters,
        };
    }

    private extractQuality(parameters: Map<string, string>): number
    {
        const rawQuality = parameters.get("q");

        if (rawQuality === undefined)
        {
            return 1;
        }

        const quality = Number(rawQuality);

        if (Number.isNaN(quality))
        {
            return 1;
        }

        if (quality < 0)
        {
            return 0;
        }

        if (quality > 1)
        {
            return 1;
        }

        return quality;
    }
}
