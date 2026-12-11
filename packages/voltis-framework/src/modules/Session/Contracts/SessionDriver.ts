import type { Instant } from "#voltis/modules/DateTime/Instant";
import type { SessionFindOutcome } from "#voltis/modules/Session/Types/SessionFindOutcome";
import type { SessionLockOutcome, SessionLockRelease } from "#voltis/modules/Session/Types/SessionLockOutcome";
import type { SessionOwner } from "#voltis/modules/Session/Types/SessionOwner";
import type { SessionRecord } from "#voltis/modules/Session/Types/SessionRecord";
import type { SessionSave } from "#voltis/modules/Session/Types/SessionSave";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";
import type { SessionWriteOutcome } from "#voltis/modules/Session/Types/SessionWriteOutcome";

/**
 * Where sessions are stored. It has no SQL in it, so another store can
 * implement it, and every record carries its own deadline, so a store that
 * expires keys by itself can use it.
 *
 * Every verb answers a named outcome, never a bare boolean. The two
 * writes a request makes to the session it loaded, its save and its
 * record of activity, are fenced on the hash it loaded the session by:
 * once the session's ID has been rotated, or the session revoked, they
 * write nothing. A request that invalidates its session is not fenced:
 * it deletes the row by its id, whatever ID the row holds by then. The
 * one fenced deletion is `deleteUnlessReplacedOrLocked()`, for a
 * session ended over what a request read with it.
 */
export interface SessionDriver
{
    /** Fails with the store's own error when the store is not ready to hold sessions. */
    requireReady(): Promise<void>;

    /** Finds the session whose ID hashes to `tokenHash`. */
    find(tokenHash: string): Promise<SessionFindOutcome>;

    create(record: SessionRecord): Promise<void>;

    /** Applies one request's changes, merging by key. */
    save(change: SessionSave): Promise<SessionWriteOutcome>;

    /** Records that the session was used, and from where. */
    touch(
        sessionId: string,
        loadedTokenHash: string,
        activity: { readonly at: Instant; readonly ipAddress: string | null; readonly userAgent: string | null }
    ): Promise<SessionWriteOutcome>;

    /**
     * A user's sessions that have not expired: `now` is judged against each
     * deadline, and `idleSince` is the earliest last activity that still
     * counts as in use.
     */
    listForUser(userId: SessionUserId, now: Instant, idleSince: Instant): Promise<readonly SessionRecord[]>;

    /**
     * The sessions among `sessionIds` that have not expired, judged as
     * `listForUser()` judges one, each with the user it belongs to. An
     * id no stored session has, and a session that has expired or whose
     * row cannot be read, is left out. Every id given is a uuid, and a
     * read of no ids runs no statement.
     */
    findLiveOwnersByIds(sessionIds: readonly string[], now: Instant, idleSince: Instant): Promise<readonly SessionOwner[]>;

    /**
     * The same sessions as `findLiveOwnersByIds()` answers, each as its
     * whole record, for a caller that reads a stored value. It reads
     * every stored value of each session, so it is asked only for the
     * sessions whose values are needed.
     */
    findLiveByIds(sessionIds: readonly string[], now: Instant, idleSince: Instant): Promise<readonly SessionRecord[]>;

    /** Deletes one session by its id, whoever it belongs to. Answers how many rows went. */
    deleteById(sessionId: string): Promise<number>;

    /**
     * Deletes one session by its id, only while it still holds the ID
     * the caller loaded it by and no other request holds an unexpired
     * lease on it: `ownLockOwner` is the owner of the lease the caller
     * itself holds, or `null` when it holds none. Answers how many rows
     * went, which is 0 for a session another request has given a new
     * ID, holds the lease of, or has already deleted.
     */
    deleteUnlessReplacedOrLocked(sessionId: string, loadedTokenHash: string, ownLockOwner: string | null, now: Instant): Promise<number>;

    /** Deletes one session by its id, only when it belongs to `userId`. */
    deleteByIdForUser(sessionId: string, userId: SessionUserId): Promise<number>;

    /** Deletes a user's sessions, sparing `exceptSessionId` when one is named. */
    deleteForUser(userId: SessionUserId, exceptSessionId: string | null): Promise<number>;

    /**
     * Deletes every session in the store, every user's and every guest's,
     * signing everyone out.
     */
    deleteEverySession(): Promise<number>;

    /**
     * Deletes sessions past their deadline, or unused since before
     * `idleSince`, a chunk at a time, asking `shouldStop` between chunks.
     */
    deleteExpired(now: Instant, idleSince: Instant, shouldStop: () => boolean): Promise<number>;

    /**
     * Takes the session's lease for `lockOwner` until `until`, when no other
     * owner holds an unexpired one.
     */
    acquireLock(sessionId: string, loadedTokenHash: string, lockOwner: string, now: Instant, until: Instant): Promise<SessionLockOutcome>;

    /** Gives the lease up, when `lockOwner` still holds it. */
    releaseLock(sessionId: string, lockOwner: string): Promise<SessionLockRelease>;
}
