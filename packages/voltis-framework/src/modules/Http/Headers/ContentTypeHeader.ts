import { ContentTypeHeaderParser } from "@voltis/modules/Http/Headers/ContentTypeHeaderParser";

/**
 * Immutable value object representing a parsed HTTP Content-Type header.
 *
 * Use {@link ContentTypeHeader.parse} to turn a raw header string into a
 * structured object with a normalised media type and typed lookups for the
 * common parameters used across the framework (`boundary`, `charset`).
 *
 * Parameter names are compared case-insensitively; parameter values are
 * returned as authored by the client so that case-sensitive values such as
 * multipart boundaries round-trip exactly.
 */
export class ContentTypeHeader
{
    public readonly mediaType: string;
    private readonly parameters: Map<string, string>;

    public constructor(mediaType: string, parameters: Map<string, string>)
    {
        this.mediaType = mediaType;
        this.parameters = parameters;
    }

    public static parse(rawHeader: string): ContentTypeHeader
    {
        const parser = new ContentTypeHeaderParser(rawHeader);
        const parsed = parser.parse();

        return new ContentTypeHeader(parsed.mediaType, parsed.parameters);
    }

    public get boundary(): string | undefined
    {
        return this.parameter("boundary");
    }

    public get charset(): string | undefined
    {
        return this.parameter("charset");
    }

    public parameter(name: string): string | undefined
    {
        return this.parameters.get(name.toLowerCase());
    }
}
