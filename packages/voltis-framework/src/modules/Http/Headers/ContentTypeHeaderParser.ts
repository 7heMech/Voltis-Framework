export interface ParsedContentType
{
    mediaType: string;
    parameters: Map<string, string>;
}

/**
 * Parses a raw Content-Type header string into a normalised media type and a
 * map of parameters. Handles the quoted-string and backslash-escape rules
 * defined by RFC 7231 / RFC 9110 so that values like
 * `multipart/form-data; boundary="----webkit"` yield the boundary without
 * leaking literal quotes into the parsed value.
 *
 * This class is intentionally single-purpose and stateful: one parser per
 * header string, consumed via {@link parse}. Callers should prefer the
 * {@link ContentTypeHeader} value object which wraps the parser and exposes
 * the results as an immutable lookup API.
 */
export class ContentTypeHeaderParser
{
    private readonly source: string;
    private cursor: number;

    public constructor(source: string)
    {
        this.source = source;
        this.cursor = 0;
    }

    public parse(): ParsedContentType
    {
        const mediaType = this.readMediaType();
        const parameters = this.readParameters();

        return {
            mediaType: mediaType,
            parameters: parameters,
        };
    }

    private readMediaType(): string
    {
        const separatorIndex = this.source.indexOf(";");

        if (separatorIndex === -1)
        {
            this.cursor = this.source.length;

            return this.source.trim().toLowerCase();
        }

        const rawMediaType = this.source.slice(0, separatorIndex);
        this.cursor = separatorIndex;

        return rawMediaType.trim().toLowerCase();
    }

    private readParameters(): Map<string, string>
    {
        const parameters = new Map<string, string>();

        while (!this.isAtEnd())
        {
            this.skipSeparatorsAndWhitespace();

            if (this.isAtEnd())
            {
                break;
            }

            const parameterName = this.readParameterName();

            if (this.currentCharacter() !== "=")
            {
                this.skipToNextParameter();
                continue;
            }

            this.advance();
            this.skipWhitespace();

            const parameterValue = this.currentCharacter() === "\""
                ? this.readQuotedValue()
                : this.readUnquotedValue();

            if (parameterName.length > 0)
            {
                parameters.set(parameterName, parameterValue);
            }

            this.skipToNextParameter();
        }

        return parameters;
    }

    private readParameterName(): string
    {
        const start = this.cursor;

        while (!this.isAtEnd() && this.currentCharacter() !== "=" && this.currentCharacter() !== ";")
        {
            this.advance();
        }

        return this.source.slice(start, this.cursor).trim().toLowerCase();
    }

    private readQuotedValue(): string
    {
        this.advance();
        let value = "";

        while (!this.isAtEnd())
        {
            const character = this.currentCharacter();

            if (character === "\\")
            {
                const escapedCharacter = this.source[this.cursor + 1];

                if (escapedCharacter === undefined)
                {
                    this.advance();
                    break;
                }

                value += escapedCharacter;
                this.cursor += 2;
                continue;
            }

            if (character === "\"")
            {
                this.advance();
                break;
            }

            value += character;
            this.advance();
        }

        return value;
    }

    private readUnquotedValue(): string
    {
        const start = this.cursor;

        while (!this.isAtEnd() && this.currentCharacter() !== ";")
        {
            this.advance();
        }

        return this.source.slice(start, this.cursor).trim();
    }

    private skipSeparatorsAndWhitespace(): void
    {
        while (!this.isAtEnd() && this.isSeparatorOrWhitespace(this.currentCharacter()))
        {
            this.advance();
        }
    }

    private skipWhitespace(): void
    {
        while (!this.isAtEnd() && this.isWhitespace(this.currentCharacter()))
        {
            this.advance();
        }
    }

    private skipToNextParameter(): void
    {
        while (!this.isAtEnd() && this.currentCharacter() !== ";")
        {
            this.advance();
        }

        if (!this.isAtEnd())
        {
            this.advance();
        }
    }

    private currentCharacter(): string
    {
        return this.source[this.cursor] ?? "";
    }

    private advance(): void
    {
        this.cursor += 1;
    }

    private isAtEnd(): boolean
    {
        return this.cursor >= this.source.length;
    }

    private isWhitespace(character: string): boolean
    {
        return character === " " || character === "\t";
    }

    private isSeparatorOrWhitespace(character: string): boolean
    {
        return character === ";" || this.isWhitespace(character);
    }
}
