import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import { SessionUserIdError } from "#voltis/modules/Session/Errors/SessionUserIdError";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * Checks the ids handed to the session before any of them reaches SQL: a
 * user id the `user_id` column could not hold is refused, and a session
 * id that is not a uuid is known to name no session. A malformed uuid
 * would otherwise fail at the server, as an error, where the answer is
 * simply that no such session exists.
 */
export class SessionIdentifiers
{
    public static readonly displayName: string = "SessionIdentifiers";

    /** Postgres reads a uuid in either case. */
    private static readonly UUID_PATTERN: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

    /**
     * Throws `SessionUserIdError`, naming what was given by kind, when
     * `userId` is not what `userIdType` says the column holds: a safe
     * integer for `bigint`, a uuid string for `uuid`.
     */
    public static requireUserId(userId: unknown, userIdType: SessionUserIdType): asserts userId is SessionUserId
    {
        const isStorable = userIdType === SessionUserIdType.Bigint
            ? typeof userId === "number" && Number.isSafeInteger(userId)
            : SessionIdentifiers.isUuid(userId);

        if (isStorable === false)
        {
            throw new SessionUserIdError(userIdType, SessionIdentifiers.describeRefusedUserId(userId, userIdType));
        }
    }

    /** Whether `value` could be a session's id. One that could not names no session. */
    public static isSessionId(value: unknown): value is string
    {
        return SessionIdentifiers.isUuid(value);
    }

    private static isUuid(value: unknown): value is string
    {
        return typeof value === "string" && SessionIdentifiers.UUID_PATTERN.test(value);
    }

    /** What a refused user id was, by kind, never its value. */
    private static describeRefusedUserId(userId: unknown, userIdType: SessionUserIdType): string
    {
        if (typeof userId === "number" && userIdType === SessionUserIdType.Bigint)
        {
            return "a number that is not a safe integer";
        }

        if (typeof userId === "string" && userIdType === SessionUserIdType.Uuid)
        {
            return "a string that is not a uuid";
        }

        if (userId === null)
        {
            return "null";
        }

        const typeName = typeof userId;

        return /^[aeiou]/u.test(typeName) ? `an ${typeName}` : `a ${typeName}`;
    }
}
