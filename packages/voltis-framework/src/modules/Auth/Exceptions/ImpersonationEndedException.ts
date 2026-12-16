import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";

/**
 * Thrown for a request that would change something, when the request
 * found that signing in as another user had just ended by itself: at
 * its time limit, because the app's rule no longer allows it, or
 * because the other user is gone. The page that sent the request showed
 * the other user, so the request is not run as the impersonator
 * instead. Answered with a `403` whose code is `impersonation_ended`.
 */
export class ImpersonationEndedException extends HttpException
{
    public static override readonly displayName: string = "ImpersonationEndedException";

    public constructor(options?: { cause?: unknown })
    {
        super(
            HttpStatus.FORBIDDEN,
            "impersonation_ended",
            "You are no longer signed in as another user, so this was not done. Reload the page.",
            options?.cause === undefined ? undefined : { cause: options.cause }
        );
        this.name = "ImpersonationEndedException";
    }
}
