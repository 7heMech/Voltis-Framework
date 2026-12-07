import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown when `context.auth`, `context.user` or one of the auth
 * middleware is used on a route `LoadAuthenticatedUserMiddleware` did
 * not run on. That middleware is what finds out who is signed in, so
 * without it there is no answer to give, and a guess would treat a
 * signed-in user as a guest or leave a route open.
 */
export class AuthNotStartedError extends AuthError
{
    public static override readonly displayName: string = "AuthNotStartedError";

    public override readonly code = "auth-not-started" as const;

    /** What was used, such as `context.user`. */
    public readonly usedMember: string;

    public constructor(usedMember: string, options?: { cause?: unknown })
    {
        super(
            `${usedMember} was used on a route that LoadAuthenticatedUserMiddleware did not run on, so nothing has ` +
            "found out who is signed in. Add HttpGroup.Web to the route's middleware: it starts the session and loads " +
            "the signed-in user. HttpGroup.Auth goes beside it, never in its place.",
            options
        );
        this.name = "AuthNotStartedError";
        this.usedMember = usedMember;
    }
}
