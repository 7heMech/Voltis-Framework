import { SessionError } from "@voltis/modules/Session/Errors/SessionError";

/**
 * Thrown by `context.session` when no session was started for the
 * request: its route has no session middleware, or sessions are turned
 * off. `reason` says which.
 */
export class SessionNotStartedError extends SessionError
{
    public static override readonly displayName: string = "SessionNotStartedError";

    public override readonly code = "session-not-started" as const;

    public readonly reason: "sessions-disabled" | "no-session-middleware";

    public constructor(reason: "sessions-disabled" | "no-session-middleware", options?: { cause?: unknown })
    {
        super(
            reason === "sessions-disabled"
                ? "context.session was read, but sessions are turned off: session.enabled is false in config/session.ts."
                : "context.session was read on a route the session middleware does not run on. Give the route, or a " +
                  "group it is in, SessionMiddleware from voltis/session.",
            options
        );
        this.name = "SessionNotStartedError";
        this.reason = reason;
    }
}
