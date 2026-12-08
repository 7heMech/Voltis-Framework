import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import type { RequestInputSurface } from "@voltis/modules/Http/Enums/RequestInputSurface";
import type { KeyExpansionError } from "@voltis/modules/Utilities/BracketKeyExpander/Errors/KeyExpansionError";

/**
 * Thrown when an inbound request's bracket-notation input cannot be expanded because it breaches a
 * structural safety limit — too deeply nested (`maxDepth`) or carrying too many fields
 * (`maxFields`). Renders as HTTP 400 Bad Request.
 *
 * Distinct from {@link MalformedBodyException} ("the body could not be parsed as its declared
 * type"): here the body or query string parsed cleanly, but its *shape* exceeded a denial-of-service
 * guard. The two share the 400 status but carry different `code`s so userland can log a too-complex
 * input — a possible abuse signal — distinctly from a parse failure.
 *
 * Echoing the raw key is deliberate and safe. The client-facing message includes the offending key
 * verbatim (e.g. `Input key "a[b][c]…" nests …`) because naming the field that breached the limit is
 * genuinely useful diagnostics. This intentionally diverges from {@link MalformedRouteParameterException},
 * which withholds its raw value — and it holds because every sink neutralises the user-controlled key:
 * the negotiated HTML error page HTML-escapes the message (`ErrorPageRenderer`), so a `<script>`-bearing
 * key renders inert; the JSON path serialises via `JSON.stringify` under `application/json; charset=utf-8`
 * and only fires for an `Accept: application/json` caller (a browser navigation gets the escaped HTML
 * page, never the JSON), so it is not a reflected-XSS vector; the response reaches only the sender; and a
 * 4xx is not logged by the default handler, so there is no log-injection sink. The underlying
 * {@link KeyExpansionError} object (its stack and internals) is preserved only as `cause` for server-side
 * diagnostics and is never serialised into the response.
 */
export class MalformedInputException extends HttpException
{
    public static override readonly displayName: string = "MalformedInputException";

    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(
            HttpStatus.BAD_REQUEST,
            "malformed_input",
            message ?? "The request input could not be expanded.",
            options
        );
        this.name = "MalformedInputException";
    }

    /**
     * Build the 400 for a failed expansion of a given surface (the request body, or its query
     * string), preserving the engine error as `cause`.
     */
    public static fromExpansionError(
        error: KeyExpansionError,
        surface: RequestInputSurface
    ): MalformedInputException
    {
        return new MalformedInputException(
            `The request ${surface} could not be expanded: ${error.message}`,
            { cause: error }
        );
    }
}
