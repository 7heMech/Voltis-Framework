import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import type { KeyExpansionError } from "@voltis/modules/Utilities/BracketKeyExpander/Errors/KeyExpansionError";

/**
 * Thrown when an inbound request's bracket-notation input cannot be expanded because it breaches a
 * structural safety limit — too deeply nested (`maxDepth`) or carrying too many fields
 * (`maxFields`). Renders as HTTP 400 Bad Request.
 *
 * Distinct from {@link MalformedBodyException} ("the body could not be parsed as its declared
 * type"): here the body or query string parsed cleanly, but its *shape* exceeded a denial-of-service
 * guard. The two share the 400 status but carry different `code`s so userland can log a too-complex
 * input — a possible abuse signal — distinctly from a parse failure. The underlying
 * {@link KeyExpansionError} is preserved via `cause` for diagnostics without leaking into the
 * response body.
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
        surface: "body" | "query"
    ): MalformedInputException
    {
        return new MalformedInputException(
            `The request ${surface} could not be expanded: ${error.message}`,
            { cause: error }
        );
    }
}
