import type { EstablishedCountReading } from "@voltis/modules/Auth/Types/EstablishedCountReading";
import { FrameworkSessionValues } from "@voltis/modules/Session/FrameworkSessionValues";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import type { RequestSession } from "@voltis/modules/Session/RequestSession";

/**
 * The sessions-invalidated count a session was established under, kept
 * in the session among the framework's own values, where no key of an
 * application's reaches it and `flush()` leaves it.
 *
 * A session works only while this count is still its user's. A password
 * reset or change that should end sessions raises the user's count, and
 * every session made under the old one stops working at its next
 * request, whether or not deleting it succeeded.
 */
export class EstablishedSessionCount
{
    public static readonly displayName: string = "EstablishedSessionCount";

    public static read(session: RequestSession): EstablishedCountReading
    {
        const storedCount = FrameworkSessionValues.read(session, SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_COUNT);

        if (storedCount === undefined)
        {
            return { state: "absent" };
        }

        if (typeof storedCount !== "number" || Number.isSafeInteger(storedCount) === false || storedCount < 0)
        {
            return { state: "invalid" };
        }

        return { state: "held", count: storedCount };
    }

    public static write(session: RequestSession, sessionsInvalidatedCount: number): void
    {
        FrameworkSessionValues.write(session, SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_COUNT, sessionsInvalidatedCount);
    }
}
