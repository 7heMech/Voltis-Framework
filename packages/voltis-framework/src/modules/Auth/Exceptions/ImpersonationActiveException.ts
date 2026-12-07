import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";

/**
 * Thrown while signed in as another user, for what is never done
 * then: signing in as anyone, changing the password, asking for a
 * change of email address, confirming it, sending its code again or
 * cancelling it, and any route that carries
 * `RefuseWhileImpersonatingMiddleware`. Answered with a `403` whose
 * code is `impersonating`.
 */
export class ImpersonationActiveException extends HttpException
{
    public static override readonly displayName: string = "ImpersonationActiveException";

    public constructor(options?: { cause?: unknown })
    {
        super(
            HttpStatus.FORBIDDEN,
            "impersonating",
            "This cannot be done while you are signed in as another user.",
            options?.cause === undefined ? undefined : { cause: options.cause }
        );
        this.name = "ImpersonationActiveException";
    }
}
