/**
 * Thrown by `context.auth` and `context.user` when the context was
 * built with no auth system behind it: a kernel run without the Auth
 * module, or a context a test built by hand.
 *
 * A wiring mistake, not an HTTP-status response, so it extends `Error`
 * directly: the default handler logs it in full and answers with a
 * generic 500.
 */
export class AuthUnavailableError extends Error
{
    public static readonly displayName: string = "AuthUnavailableError";

    public readonly code = "http-auth-unavailable" as const;

    public constructor(usedMember: string, options?: { cause?: unknown })
    {
        super(
            `${usedMember} is unavailable because this Context was built with no auth system: the app runs without the ` +
            "Auth module, or the Context was built by hand. In a test, build the Context with an auth binding.",
            options as ErrorOptions | undefined
        );
        this.name = "AuthUnavailableError";
    }
}
