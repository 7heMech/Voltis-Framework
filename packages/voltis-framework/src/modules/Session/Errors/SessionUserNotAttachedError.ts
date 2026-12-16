import { SessionError } from "#voltis/modules/Session/Errors/SessionError";

/**
 * Thrown by `session.revokeOthers()` when the session has no user: there
 * is nobody whose other sessions could be revoked. Attach the user first.
 */
export class SessionUserNotAttachedError extends SessionError
{
    public static override readonly displayName: string = "SessionUserNotAttachedError";

    public override readonly code = "session-user-not-attached" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "session.revokeOthers() was called on a session with no user attached, so there is no user whose other " +
            "sessions could be revoked. Call session.attachUser() first.",
            options
        );
        this.name = "SessionUserNotAttachedError";
    }
}
