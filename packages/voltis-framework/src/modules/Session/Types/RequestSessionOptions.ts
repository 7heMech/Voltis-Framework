import type { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * What the lifecycle hands a `RequestSession` beside its values and its
 * identity: the settings it checks input against, and the one thing it
 * does that reaches the store before the request's save.
 */
export type RequestSessionOptions = {
    /** `flashInput()` never keeps an input whose name contains one of these, such as `password`. */
    readonly neverFlashedInputNameParts: readonly string[];

    /** `flashInput()` never keeps an input whose whole name is one of these, such as `pin`. */
    readonly neverFlashedInputNames: readonly string[];

    /** The type a user id must have to fit the `user_id` column. */
    readonly userIdType: SessionUserIdType;

    /** The request's user agent as the session stores it, which `device` is read from when asked for. */
    readonly userAgent: string | null;

    /**
     * Deletes `userId`'s sessions now, sparing `sparedSessionId` when it
     * names one, and answers how many it deleted.
     */
    readonly revokeOtherSessions: (userId: SessionUserId, sparedSessionId: string | null) => Promise<number>;
};
