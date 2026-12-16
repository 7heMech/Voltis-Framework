import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";

/**
 * Thrown when a matched route's path parameter cannot be percent-decoded — its
 * raw value carries a malformed `%`-escape (a lone `%`, `%ZZ`, a truncated
 * `%E0%A4`, or bytes that are not valid UTF-8).
 *
 * Voltis URL-decodes path parameters before exposing them on `request.params`,
 * so handlers receive the logical value (`"José"`, not `"Jos%C3%A9"`). A value
 * that cannot be decoded is malformed CLIENT input, not a server fault, so it is
 * rejected loud as 400 rather than silently corrupted (the `U+FFFD` a non-fatal
 * decoder would insert) or surfaced as an opaque 500 from an uncaught
 * `URIError`. This mirrors the fatal-decoder posture the request body uses for
 * malformed UTF-8.
 *
 * The offending raw value is deliberately NOT placed in the client-facing
 * message — echoing unvalidated bytes back is its own small hazard. The original
 * `URIError` is preserved as `cause` for server-side diagnostics, and the
 * parameter name is exposed for programmatic handling.
 *
 * Renders as HTTP 400 Bad Request.
 */
export class MalformedRouteParameterException extends HttpException
{
    public static override readonly displayName: string = "MalformedRouteParameterException";

    public readonly parameterName: string;

    public constructor(parameterName: string, options?: { cause?: unknown })
    {
        super(
            HttpStatus.BAD_REQUEST,
            "malformed_route_parameter",
            `The '${parameterName}' route parameter is not valid percent-encoded UTF-8.`,
            options
        );
        this.name = "MalformedRouteParameterException";
        this.parameterName = parameterName;
    }
}
