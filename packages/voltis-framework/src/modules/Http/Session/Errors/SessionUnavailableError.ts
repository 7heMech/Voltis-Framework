/**
 * Thrown by `context.session` when the context was built with no session
 * system behind it: a kernel run without the Session module, or a context
 * a test built by hand.
 *
 * A wiring mistake, not an HTTP-status response, so it extends `Error`
 * directly: the default handler logs it in full and answers with a
 * generic 500.
 */
export class SessionUnavailableError extends Error
{
    public static readonly displayName: string = "SessionUnavailableError";

    public readonly code = "http-session-unavailable" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "context.session is unavailable because this Context was built with no session system: the app runs " +
            "without the Session module, or the Context was built by hand. In a test, build the Context with a session binding.",
            options as ErrorOptions | undefined
        );
        this.name = "SessionUnavailableError";
    }
}
