import { AuthValueDomain } from "#voltis/modules/Auth/Internal/AuthValueDomain";
import type { ActiveImpersonation } from "#voltis/modules/Auth/Types/ActiveImpersonation";
import type { ImpersonationStateReading } from "#voltis/modules/Auth/Types/ImpersonationStateReading";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { FrameworkSessionValues } from "#voltis/modules/Session/FrameworkSessionValues";
import { SessionFrameworkKeys } from "#voltis/modules/Session/Internal/SessionFrameworkKeys";
import type { RequestSession } from "#voltis/modules/Session/RequestSession";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * The record that a session's user is signed in as another user, kept
 * in the session among the framework's own values, where no key of an
 * application's reaches it and `flush()` leaves it.
 *
 * The session stays the impersonator's own throughout. This record is
 * the only thing that makes a request act as the other user, and only
 * while every field of it passes: a record that is missing, cannot be
 * read or names another impersonator leaves the request as the
 * session's own user.
 *
 * It holds the two ids, when it began, how long it may last and whether
 * it is read-only. The reason given for it is never kept here.
 */
export class ImpersonationState
{
    public static readonly displayName: string = "ImpersonationState";

    /** The stored record's own keys. Nothing else in a stored value is read. */
    private static readonly STORED_KEYS: readonly string[] = ["impersonatorId", "userId", "startedAtMs", "maxDurationMs", "readOnly"];

    public static read(session: RequestSession, isUserId: (candidate: unknown) => candidate is SessionUserId): ImpersonationStateReading
    {
        return ImpersonationState.readingOf(FrameworkSessionValues.read(session, SessionFrameworkKeys.AUTH_IMPERSONATION), isUserId);
    }

    /**
     * Reads a record out of a value a stored session held under the
     * record's key, which is what a session read outside its own
     * request hands over. Every field is judged against what its use
     * can carry, and the record is rebuilt from the fields that passed.
     */
    public static readingOf(storedState: unknown, isUserId: (candidate: unknown) => candidate is SessionUserId): ImpersonationStateReading
    {
        if (storedState === undefined)
        {
            return { state: "absent" };
        }

        if (typeof storedState !== "object" || storedState === null || Array.isArray(storedState))
        {
            return { state: "invalid" };
        }

        const impersonatorId: unknown = ImpersonationState.ownFieldOf(storedState, "impersonatorId");
        const userId: unknown = ImpersonationState.ownFieldOf(storedState, "userId");
        const startedAtMs: unknown = ImpersonationState.ownFieldOf(storedState, "startedAtMs");
        const maxDurationMs: unknown = ImpersonationState.ownFieldOf(storedState, "maxDurationMs");
        const readOnly: unknown = ImpersonationState.ownFieldOf(storedState, "readOnly");

        if (isUserId(impersonatorId) === false || isUserId(userId) === false || typeof readOnly !== "boolean")
        {
            return { state: "invalid" };
        }

        if (ImpersonationState.isDuration(maxDurationMs) === false || ImpersonationState.isStartTime(startedAtMs, maxDurationMs) === false)
        {
            return { state: "invalid" };
        }

        return {
            state: "held",
            impersonation: ImpersonationState.buildImpersonation(impersonatorId, userId, startedAtMs, maxDurationMs, readOnly),
        };
    }

    /**
     * Builds the value for one user signed in as another from
     * `startedAtMs`, with the time it ends by itself worked out from its
     * start and how long it may last.
     */
    public static buildImpersonation(
        impersonatorId: SessionUserId,
        userId: SessionUserId,
        startedAtMs: number,
        maxDurationMs: number,
        isReadOnly: boolean
    ): ActiveImpersonation
    {
        return {
            impersonatorId: impersonatorId,
            userId: userId,
            startedAt: Instant.fromEpochMilliseconds(startedAtMs),
            maxDurationMs: maxDurationMs,
            endsAt: Instant.fromEpochMilliseconds(startedAtMs + maxDurationMs),
            isReadOnly: isReadOnly,
        };
    }

    public static write(session: RequestSession, impersonation: ActiveImpersonation): void
    {
        FrameworkSessionValues.write(session, SessionFrameworkKeys.AUTH_IMPERSONATION, {
            impersonatorId: impersonation.impersonatorId,
            userId: impersonation.userId,
            startedAtMs: impersonation.startedAt.toEpochMilliseconds(),
            maxDurationMs: impersonation.maxDurationMs,
            readOnly: impersonation.isReadOnly,
        });
    }

    public static remove(session: RequestSession): void
    {
        FrameworkSessionValues.remove(session, SessionFrameworkKeys.AUTH_IMPERSONATION);
    }

    /**
     * Whether `candidate` is a length of time an impersonation can be
     * given: a whole number of milliseconds, more than none, and no
     * longer than a time can be stored for.
     */
    public static isDuration(candidate: unknown): candidate is number
    {
        return typeof candidate === "number"
            && Number.isSafeInteger(candidate)
            && candidate > 0
            && candidate <= AuthValueDomain.MAXIMUM_EPOCH_MS;
    }

    /** Whether `candidate` is a start time whose end, `maxDurationMs` later, is still a time that can be held. */
    private static isStartTime(candidate: unknown, maxDurationMs: number): candidate is number
    {
        return typeof candidate === "number"
            && Number.isSafeInteger(candidate)
            && candidate >= 0
            && candidate + maxDurationMs <= AuthValueDomain.MAXIMUM_EPOCH_MS;
    }

    /** A field the record itself holds: one inherited from a prototype, or outside the record's keys, is never read. */
    private static ownFieldOf(storedState: object, fieldName: string): unknown
    {
        return ImpersonationState.STORED_KEYS.includes(fieldName) && Object.hasOwn(storedState, fieldName)
            ? Reflect.get(storedState, fieldName)
            : undefined;
    }
}
