import type { EstablishedStampReading } from "@voltis/modules/Auth/Types/EstablishedStampReading";
import { FrameworkSessionValues } from "@voltis/modules/Session/FrameworkSessionValues";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import type { RequestSession } from "@voltis/modules/Session/RequestSession";

/**
 * The sessions-invalidated stamp a session was established under, kept
 * in the session among the framework's own values, where no key of an
 * application's reaches it and `flush()` leaves it.
 *
 * A session works only while this stamp is still its user's. A password
 * reset or change that should end sessions gives the user a new stamp,
 * and every session made under the old one stops working at its next
 * request, whether or not deleting it succeeded.
 *
 * A stamp is the text of a random UUID, as the database writes one:
 * the users table's column fills itself with one when a row is
 * inserted, and every write that replaces it asks the database for
 * another.
 */
export class EstablishedSessionStamp
{
    public static readonly displayName: string = "EstablishedSessionStamp";

    /** A UUID as PostgreSQL writes it as text: lower-case, in five groups. */
    private static readonly STAMP_PATTERN: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

    public static read(session: RequestSession): EstablishedStampReading
    {
        return EstablishedSessionStamp.readingOf(
            FrameworkSessionValues.read(session, SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP)
        );
    }

    /**
     * Reads a stamp out of a value a stored session held under the
     * stamp's key, which is what a session read outside its own request
     * hands over.
     */
    public static readingOf(storedStamp: unknown): EstablishedStampReading
    {
        if (storedStamp === undefined)
        {
            return { state: "absent" };
        }

        if (EstablishedSessionStamp.isStamp(storedStamp) === false)
        {
            return { state: "invalid" };
        }

        return { state: "held", stamp: storedStamp };
    }

    public static write(session: RequestSession, sessionsInvalidatedStamp: string): void
    {
        FrameworkSessionValues.write(session, SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP, sessionsInvalidatedStamp);
    }

    /** Whether `candidate` is text of a stamp's shape. */
    public static isStamp(candidate: unknown): candidate is string
    {
        return typeof candidate === "string" && EstablishedSessionStamp.STAMP_PATTERN.test(candidate);
    }
}
