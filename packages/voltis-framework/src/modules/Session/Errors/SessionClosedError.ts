import { SessionError } from "#voltis/modules/Session/Errors/SessionError";

/**
 * Thrown when a session is used after its response was finalised. The
 * session is saved once, as the response's headers are about to be sent,
 * and its cookie goes with them, so nothing read or written after that
 * point could be saved, or kept out of a shared cache.
 */
export class SessionClosedError extends SessionError
{
    public static override readonly displayName: string = "SessionClosedError";

    public override readonly code = "session-closed" as const;

    /** The member that was used, such as `put()`. */
    public readonly member: string;

    public constructor(member: string, options?: { cause?: unknown })
    {
        super(
            `The session's ${member} was used after the response was finalised. A session is saved once, as the response's ` +
            "headers are about to be sent. Read what a streamed response needs from the session before the stream starts.",
            options
        );
        this.name = "SessionClosedError";
        this.member = member;
    }
}
