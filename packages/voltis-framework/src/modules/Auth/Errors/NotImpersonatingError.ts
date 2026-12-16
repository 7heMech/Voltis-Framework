import { AuthError } from "#voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown by `context.auth.stopImpersonating()` when the request's user
 * is not signed in as another user, so there is nothing to stop. Read
 * `context.auth.isImpersonating` first where a route can be reached
 * either way.
 */
export class NotImpersonatingError extends AuthError
{
    public static override readonly displayName: string = "NotImpersonatingError";

    public override readonly code = "auth-not-impersonating" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "context.auth.stopImpersonating() was called on a request whose user is not signed in as another user. " +
            "Check context.auth.isImpersonating before calling it.",
            options
        );
        this.name = "NotImpersonatingError";
    }
}
