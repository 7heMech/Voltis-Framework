import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";

/**
 * Thrown by `RequireGuestMiddleware` when a signed-in user asks for a
 * route that is only for visitors who are not signed in, such as the
 * sign-in or sign-up page's own routes. A script is answered with a
 * `403`. A browser asking for a page is sent to `auth.pages.home`
 * instead, and never sees this.
 */
export class AlreadyAuthenticatedException extends HttpException
{
    public static override readonly displayName: string = "AlreadyAuthenticatedException";

    public constructor(options?: { cause?: unknown })
    {
        super(
            HttpStatus.FORBIDDEN,
            "already_authenticated",
            "This is only for visitors who are not signed in.",
            options?.cause === undefined ? undefined : { cause: options.cause }
        );
        this.name = "AlreadyAuthenticatedException";
    }
}
