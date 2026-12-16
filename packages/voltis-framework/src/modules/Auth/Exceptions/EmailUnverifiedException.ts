import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";

/**
 * Thrown by `RequireVerifiedEmailMiddleware` when the signed-in user's
 * email address is not verified. A script is answered with a `403`
 * whose code is `email_unverified`, which a page reads to show its
 * verify screen. A browser asking for a page is sent to
 * `auth.pages.verifyEmail` instead, and never sees this.
 */
export class EmailUnverifiedException extends HttpException
{
    public static override readonly displayName: string = "EmailUnverifiedException";

    public constructor(options?: { cause?: unknown })
    {
        super(
            HttpStatus.FORBIDDEN,
            "email_unverified",
            "Your email address must be verified first.",
            options?.cause === undefined ? undefined : { cause: options.cause }
        );
        this.name = "EmailUnverifiedException";
    }
}
