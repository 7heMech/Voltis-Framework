import { SessionClosedError } from "@voltis/modules/Session/Errors/SessionClosedError";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import type { SessionState } from "@voltis/modules/Session/Internal/SessionState";
import { RequestSession } from "@voltis/modules/Session/RequestSession";
import type { SessionValue } from "@voltis/modules/Session/Types/SessionValue";

/**
 * How another framework module keeps a value of its own in a request's
 * session, among the values the framework keeps for itself. Such a
 * value is stored and saved with the session, and no key of an
 * application's can read, change or remove it: `flush()` leaves it, and
 * every member that takes an application's key refuses one that begins
 * with `$`. Invalidating the session removes it, with everything else.
 *
 * Only a key `SessionFrameworkKeys` keeps for another module is taken.
 * The session's own keys, such as its CSRF token, are refused, so no
 * module changes them from here.
 *
 * Framework modules import this class by its path. It is not exported
 * from `voltis/session`.
 */
export class FrameworkSessionValues
{
    public static readonly displayName: string = "FrameworkSessionValues";

    /** The value kept under `frameworkKey`, or `undefined` when the session holds none. */
    public static read(session: RequestSession, frameworkKey: string): SessionValue | undefined
    {
        return FrameworkSessionValues.openStateOf(session, frameworkKey).read(frameworkKey);
    }

    /**
     * Keeps `value` under `frameworkKey`, or throws `SessionValueError`
     * for a value a session cannot store.
     */
    public static write(session: RequestSession, frameworkKey: string, value: unknown): void
    {
        FrameworkSessionValues.openStateOf(session, frameworkKey).write(frameworkKey, value);
    }

    public static remove(session: RequestSession, frameworkKey: string): void
    {
        FrameworkSessionValues.openStateOf(session, frameworkKey).remove(frameworkKey);
    }

    /**
     * The session's state, once the key is one kept for another module
     * and the session is still open. A closed session has been saved,
     * so a value written to it now would never be stored.
     */
    private static openStateOf(session: RequestSession, frameworkKey: string): SessionState
    {
        if (SessionFrameworkKeys.isKeptForAnotherModule(frameworkKey) === false)
        {
            throw new Error(
                `FrameworkSessionValues takes only a key SessionFrameworkKeys keeps for another framework module, and '${frameworkKey}' is not one.`
            );
        }

        const state = RequestSession.stateBehind(session);

        if (state.isClosed)
        {
            throw new SessionClosedError("framework values");
        }

        state.noteUse();

        return state;
    }
}
