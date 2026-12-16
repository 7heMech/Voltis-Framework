import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import type { HttpExceptionOptions } from "#voltis/modules/Http/Types/HttpExceptionOptions";

/**
 * Thrown when an inbound request's input breaches a structural safety limit. Renders as HTTP 400
 * Bad Request. Two kinds of input have such limits: bracket-notation input (a form body or a query
 * string) that cannot be expanded because it is too deeply nested (`maxDepth`) or carries too many
 * fields (`maxFields`), and a JSON body that nests deeper, or holds more values, than the
 * `http.jsonBody` limits allow. A refusal by one of those limits is its subclass
 * `InputLimitExceededException`, which names the setting and its value; this class itself is
 * also an application's to throw, for input it cannot accept. A JSON body's refusal tells the client
 * which limit it broke but not the limit's value or its setting, which stay in the message, for the
 * server.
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
 * page, never the JSON), so it is not a reflected-XSS vector; the response reaches only the sender; and the
 * default handler's debug record of a limit's refusal holds the setting and its value, never the key. The
 * underlying
 * `KeyExpansionError` object (its stack and internals) is preserved only as `cause` for server-side
 * diagnostics and is never serialised into the response.
 */
export class MalformedInputException extends HttpException
{
    public static override readonly displayName: string = "MalformedInputException";

    public constructor(message?: string, options?: HttpExceptionOptions)
    {
        super(
            HttpStatus.BAD_REQUEST,
            "malformed_input",
            message ?? "The request input could not be expanded.",
            options
        );
        this.name = "MalformedInputException";
    }
}
