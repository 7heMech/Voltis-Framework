import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

/**
 * Thrown when the server cannot produce a representation acceptable to the
 * request's `Accept` header (RFC 9110 §15.5.7). Raised by `context.respondTo`
 * when none of the offered representations match, and by the route-level
 * `.produces(...)` gate in the kernel.
 */
export class NotAcceptableException extends HttpException
{
    public static override readonly displayName: string = "NotAcceptableException";

    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(HttpStatus.NOT_ACCEPTABLE, "not_acceptable", message ?? "Not Acceptable.", options);
        this.name = "NotAcceptableException";
    }
}
