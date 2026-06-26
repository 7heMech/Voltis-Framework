import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

/**
 * Thrown when a matched route's path parameter carries a character that is
 * unsafe to expose to a handler, and the route has not explicitly opted in:
 *
 *   - an **encoded path separator** (`%2F` or `%5C`) — would decode to a literal
 *     `/` or `\`, the classic path-traversal / sink-confusion vector
 *     (`..%2F..%2Fetc%2Fpasswd` → `../../etc/passwd`). Rejected by default,
 *     matching Apache / Tomcat / nginx; a route that genuinely needs slash-
 *     bearing values opts in with `.allowEncodedSlashes()`.
 *   - a **control character** (C0 `0x00–0x1F`, DEL `0x7F`, C1 `0x80–0x9F`) in the
 *     decoded value — `%00` (NUL poisoning), `%0A` (log / response-splitting),
 *     and friends. Never legitimate in a path segment, so there is NO opt-in.
 *
 * The framework rejects these at the routing boundary so the dangerous value
 * never reaches a handler — security by default, not a documentation warning.
 * Distinct from {@link MalformedRouteParameterException}, which fires when the
 * value cannot be percent-decoded at all; this one fires when it decodes fine
 * but to something disallowed.
 *
 * The reason category is named in the message; the raw bytes are deliberately
 * NOT echoed. The parameter name is exposed for programmatic handling.
 *
 * Renders as HTTP 400 Bad Request.
 */
export class UnsafeRouteParameterException extends HttpException
{
    public static override readonly displayName: string = "UnsafeRouteParameterException";

    public readonly parameterName: string;

    public constructor(parameterName: string, reason: string)
    {
        super(
            HttpStatus.BAD_REQUEST,
            "unsafe_route_parameter",
            `The '${parameterName}' route parameter contains ${reason}, which is not allowed.`
        );
        this.name = "UnsafeRouteParameterException";
        this.parameterName = parameterName;
    }
}
