import type { Context } from "@voltis/modules/Http/Context";
import type { SessionSaveOutcome } from "@voltis/modules/Session/Types/SessionSaveOutcome";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * What a finalise listener is told once a request's session has been
 * saved: whose session it was when the request began, whose it is now,
 * and what came of the save.
 */
export type SessionFinaliseReport = {
    readonly context: Context;

    /** The id of the stored session the request loaded, or `null` when it loaded none. */
    readonly loadedSessionId: string | null;

    /**
     * The id of the session the store holds for the request now: the one
     * it loaded, or a new one its save created. `null` when the store
     * holds none, and when the save was superseded, since another
     * request then decided what is stored.
     */
    readonly storedSessionId: string | null;

    /** The user the session held when the request began, or `null` for none. */
    readonly userIdAtStart: SessionUserId | null;

    /**
     * The user the request's session holds now, or `null` for none. It
     * is what the store holds too, unless the save was superseded.
     */
    readonly userIdNow: SessionUserId | null;

    readonly save: SessionSaveOutcome;

    /**
     * The id of the session the request loaded, when the save ended it:
     * its row is no longer stored. `null` otherwise. A request that
     * invalidated its session and then stored values is told `saved`,
     * for the new session, so this is what says the loaded one is gone.
     */
    readonly endedSessionId: string | null;
};
