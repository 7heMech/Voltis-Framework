import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";

/**
 * Thrown for a request that would change something, made while signed
 * in as another user in read-only mode: any request whose method is
 * not `GET`, `HEAD` or `OPTIONS`, on a route that does not carry
 * `AllowWritesWhileImpersonatingMiddleware`. Answered with a `403`
 * whose code is `impersonation_read_only`, before the route's handler
 * runs.
 */
export class ImpersonationReadOnlyException extends HttpException
{
    public static override readonly displayName: string = "ImpersonationReadOnlyException";

    public constructor(options?: { cause?: unknown })
    {
        super(
            HttpStatus.FORBIDDEN,
            "impersonation_read_only",
            "You are signed in as another user, and can only look: nothing can be changed.",
            options?.cause === undefined ? undefined : { cause: options.cause }
        );
        this.name = "ImpersonationReadOnlyException";
    }
}
