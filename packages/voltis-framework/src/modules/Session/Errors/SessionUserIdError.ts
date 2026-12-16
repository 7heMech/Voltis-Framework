import type { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import { SessionError } from "#voltis/modules/Session/Errors/SessionError";

/**
 * Thrown when a session is given a user id that the `user_id` column
 * cannot hold: `session.userIdType` says the column is a `bigint`, which
 * takes a safe integer, or a `uuid`, which takes a uuid string. The id
 * is refused where it is given, never at the save.
 */
export class SessionUserIdError extends SessionError
{
    public static override readonly displayName: string = "SessionUserIdError";

    public override readonly code = "session-user-id-invalid" as const;

    public readonly expectedType: SessionUserIdType;

    /** What was given, by kind, never the value. */
    public readonly receivedKind: string;

    public constructor(expectedType: SessionUserIdType, receivedKind: string, options?: { cause?: unknown })
    {
        super(
            `A session was given ${receivedKind} as a user id, but session.userIdType is '${expectedType}': ` +
            (expectedType === "bigint"
                ? "the id must be an integer no larger than Number.MAX_SAFE_INTEGER."
                : "the id must be a uuid string."),
            options
        );
        this.name = "SessionUserIdError";
        this.expectedType = expectedType;
        this.receivedKind = receivedKind;
    }
}
