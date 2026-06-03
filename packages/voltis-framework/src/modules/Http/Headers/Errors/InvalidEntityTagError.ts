import { HttpHeaderError } from "@voltis/modules/Http/Headers/Errors/HttpHeaderError";

/**
 * Thrown when a string cannot be represented as an RFC 9110 §8.8.3
 * entity-tag — the opaque value contains a character outside the `etagc`
 * set (a double quote, a control character, or DEL), which would break the
 * `"..."` wire syntax.
 *
 * Raised from {@link EntityTag.create}, and therefore from
 * `response.etag(...)`. This is a programmer error — the caller chose an
 * illegal ETag value — so it throws rather than returning a `Result`.
 */
export class InvalidEntityTagError extends HttpHeaderError
{
    public static override readonly displayName: string = "InvalidEntityTagError";

    public override readonly code = "invalid-entity-tag" as const;
    public readonly input: string;

    public constructor(input: string, reason?: string, options?: { cause?: unknown })
    {
        const reasonClause = reason !== undefined ? ` ${reason}` : "";
        super(
            `Value ${JSON.stringify(input)} is not a valid RFC 9110 entity-tag.${reasonClause}`,
            options
        );
        this.name = "InvalidEntityTagError";
        this.input = input;
    }
}
