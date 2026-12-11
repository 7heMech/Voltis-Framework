import type { Instant } from "#voltis/modules/DateTime/Instant";
import type { SessionDriver } from "#voltis/modules/Session/Contracts/SessionDriver";
import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import type { SessionFindOutcome } from "#voltis/modules/Session/Types/SessionFindOutcome";
import type { SessionLockOutcome, SessionLockRelease } from "#voltis/modules/Session/Types/SessionLockOutcome";
import type { SessionOwner } from "#voltis/modules/Session/Types/SessionOwner";
import type { SessionRecord } from "#voltis/modules/Session/Types/SessionRecord";
import type { SessionSave } from "#voltis/modules/Session/Types/SessionSave";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";
import type { SessionWriteOutcome } from "#voltis/modules/Session/Types/SessionWriteOutcome";
import type { PlainDataValue } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";

/** The driver verbs a case can ask about, or make fail. */
export type InMemorySessionDriverVerb = keyof SessionDriver;

/** One call the driver received, in the order it received them. */
export type InMemorySessionDriverCall = {
    readonly verb: InMemorySessionDriverVerb;
};

/** A stored session as the driver keeps it, with the lease the lock takes. */
type StoredSession = {
    readonly record: SessionRecord;
    readonly lockOwner: string | null;
    readonly lockedUntil: Instant | null;
};

/**
 * A session store held in memory, for tests that need sessions without a
 * database. It keeps the database driver's semantics, so a case that
 * passes against it means the same against the real store:
 *
 * - every write a request makes to its own session is fenced on the hash
 *   it loaded the session by;
 * - a save removes the keys named, then merges the changed values, so
 *   two saves on different keys both stand;
 * - values come back as a fresh copy, as a `jsonb` read gives them;
 * - a user id is compared as the column compares it: a `bigint` by its
 *   digits, a `uuid` in either case;
 * - a session id is matched in either case, as its `uuid` column matches it;
 * - a lock owner must be a uuid, as the `lock_owner` column holds, and is
 *   matched in either case: one that is not a uuid is refused with an
 *   error, as the server refuses it;
 * - the hash and the id are unique, as the table's indexes make them.
 *
 * It records each call it receives, so a case can assert that a request
 * ran no query, and `failNext()` makes one verb's next call throw, for
 * the paths a store failure takes. `SessionDriverContract` holds it to the
 * same cases as the database driver.
 */
export class InMemorySessionDriver implements SessionDriver
{
    public static readonly displayName: string = "InMemorySessionDriver";

    /** A uuid in either case, as Postgres reads one. */
    private static readonly UUID_PATTERN: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

    private readonly sessionsById: Map<string, StoredSession> = new Map();

    private readonly recordedCalls: InMemorySessionDriverCall[] = [];

    private readonly scheduledFailures: Map<InMemorySessionDriverVerb, unknown> = new Map();

    /** Sessions whose row `find()` reads back as unreadable, by id, with the field it names. */
    private readonly unreadableFields: Map<string, string> = new Map();

    public constructor(
        private readonly userIdType: SessionUserIdType = SessionUserIdType.Bigint,
        private readonly pruneChunkSize: number = 5_000
    ) {}

    /** Every call received, oldest first. */
    public get calls(): readonly InMemorySessionDriverCall[]
    {
        return [...this.recordedCalls];
    }

    /** The calls received of one verb. */
    public callsOf(verb: InMemorySessionDriverVerb): number
    {
        return this.recordedCalls.filter((call) => call.verb === verb).length;
    }

    public clearCalls(): void
    {
        this.recordedCalls.length = 0;
    }

    /** Makes the next call of `verb` throw `failure`, once. */
    public failNext(verb: InMemorySessionDriverVerb, failure: unknown): void
    {
        this.scheduledFailures.set(verb, failure);
    }

    /** Every stored session, as the store holds it now: what a case reads to see what a request wrote. */
    public storedRecords(): readonly SessionRecord[]
    {
        return [...this.sessionsById.values()].map((stored) => InMemorySessionDriver.copyOf(stored.record));
    }

    /** The stored session with `sessionId`, or `null` when there is none. */
    public storedRecord(sessionId: string): SessionRecord | null
    {
        const stored = this.sessionsById.get(InMemorySessionDriver.keyOf(sessionId));

        return stored === undefined ? null : InMemorySessionDriver.copyOf(stored.record);
    }

    /** The lease a stored session's lock holds, for the lock's cases. */
    public storedLease(sessionId: string): { readonly lockOwner: string | null; readonly lockedUntil: Instant | null } | null
    {
        const stored = this.sessionsById.get(InMemorySessionDriver.keyOf(sessionId));

        return stored === undefined ? null : { lockOwner: stored.lockOwner, lockedUntil: stored.lockedUntil };
    }

    /** Stores a record as it is, as a row edited by hand is stored: no check is made of it. */
    public seed(record: SessionRecord): void
    {
        this.sessionsById.set(InMemorySessionDriver.keyOf(record.id), { record: InMemorySessionDriver.copyOf(record), lockOwner: null, lockedUntil: null });
    }

    /**
     * Makes `find()` answer that the stored session with `sessionId` is
     * unreadable, naming `field`, as the database driver answers for a row
     * whose field is outside its domain. Every other verb sees the row as
     * it is.
     */
    public markUnreadable(sessionId: string, field: string): void
    {
        this.unreadableFields.set(sessionId, field);
    }

    public async requireReady(): Promise<void>
    {
        this.receive("requireReady");
    }

    public async find(tokenHash: string): Promise<SessionFindOutcome>
    {
        this.receive("find");

        const stored = this.findByTokenHash(tokenHash);

        if (stored === null)
        {
            return { outcome: "none" };
        }

        const unreadableField = this.unreadableFields.get(stored.record.id);

        return unreadableField === undefined
            ? { outcome: "found", record: InMemorySessionDriver.copyOf(stored.record) }
            : { outcome: "unreadable", field: unreadableField };
    }

    public async create(record: SessionRecord): Promise<void>
    {
        this.receive("create");

        if (this.sessionsById.has(InMemorySessionDriver.keyOf(record.id)) || this.findByTokenHash(record.tokenHash) !== null)
        {
            throw new Error("A session with this id or token hash is already stored: the table's unique index refuses it.");
        }

        this.seed(record);
    }

    public async save(change: SessionSave): Promise<SessionWriteOutcome>
    {
        this.receive("save");

        const stored = this.fencedSession(change.sessionId, change.loadedTokenHash);

        if (stored === null)
        {
            return { outcome: "superseded" };
        }

        const values: Record<string, PlainDataValue> = {};

        for (const [storedKey, storedValue] of Object.entries(stored.record.values))
        {
            if (change.removedKeys.includes(storedKey) === false)
            {
                Object.defineProperty(values, storedKey, { value: storedValue, enumerable: true, writable: true, configurable: true });
            }
        }

        for (const [storedKey, changedValue] of Object.entries(change.changedValues))
        {
            Object.defineProperty(values, storedKey, { value: changedValue, enumerable: true, writable: true, configurable: true });
        }

        this.replace(stored, {
            ...stored.record,
            values: InMemorySessionDriver.copyOfValues(values),
            lastActivityAt: change.lastActivityAt,
            ipAddress: change.ipAddress,
            userAgent: change.userAgent,
            tokenHash: change.token.change === "rotated" ? change.token.tokenHash : stored.record.tokenHash,
            userId: change.user.change === "set" ? change.user.userId : stored.record.userId,
            expiresAt: change.deadline.change === "moved" ? change.deadline.expiresAt : stored.record.expiresAt,
        });

        return { outcome: "applied" };
    }

    public async touch(
        sessionId: string,
        loadedTokenHash: string,
        activity: { readonly at: Instant; readonly ipAddress: string | null; readonly userAgent: string | null }
    ): Promise<SessionWriteOutcome>
    {
        this.receive("touch");

        const stored = this.fencedSession(sessionId, loadedTokenHash);

        if (stored === null)
        {
            return { outcome: "superseded" };
        }

        this.replace(stored, { ...stored.record, lastActivityAt: activity.at, ipAddress: activity.ipAddress, userAgent: activity.userAgent });

        return { outcome: "applied" };
    }

    public async listForUser(userId: SessionUserId, now: Instant, idleSince: Instant): Promise<readonly SessionRecord[]>
    {
        this.receive("listForUser");

        return [...this.sessionsById.values()]
            .map((stored) => stored.record)
            .filter((record) => this.isSameUser(record.userId, userId) && record.expiresAt.isAfter(now) && record.lastActivityAt.isAfter(idleSince))
            .toSorted(InMemorySessionDriver.compareMostRecentlyUsedFirst)
            .map((record) => InMemorySessionDriver.copyOf(record));
    }

    public async findLiveOwnersByIds(sessionIds: readonly string[], now: Instant, idleSince: Instant): Promise<readonly SessionOwner[]>
    {
        this.receive("findLiveOwnersByIds");

        return this.liveRecordsAmong(sessionIds, now, idleSince).map((record) => ({ id: record.id, userId: record.userId }));
    }

    public async findLiveByIds(sessionIds: readonly string[], now: Instant, idleSince: Instant): Promise<readonly SessionRecord[]>
    {
        this.receive("findLiveByIds");

        return this.liveRecordsAmong(sessionIds, now, idleSince).map((record) => InMemorySessionDriver.copyOf(record));
    }

    public async deleteById(sessionId: string): Promise<number>
    {
        this.receive("deleteById");

        return this.sessionsById.delete(InMemorySessionDriver.keyOf(sessionId)) ? 1 : 0;
    }

    public async deleteUnlessReplacedOrLocked(
        sessionId: string,
        loadedTokenHash: string,
        ownLockOwner: string | null,
        now: Instant
    ): Promise<number>
    {
        this.receive("deleteUnlessReplacedOrLocked");

        if (ownLockOwner !== null)
        {
            InMemorySessionDriver.requireLockOwner(ownLockOwner);
        }

        const stored = this.fencedSession(sessionId, loadedTokenHash);

        if (stored === null)
        {
            return 0;
        }

        const hasLiveLease = stored.lockedUntil !== null && stored.lockedUntil.isAfter(now);
        const isOwnLease = ownLockOwner !== null && stored.lockOwner === ownLockOwner.toLowerCase();

        if (hasLiveLease && isOwnLease === false)
        {
            return 0;
        }

        this.sessionsById.delete(InMemorySessionDriver.keyOf(sessionId));

        return 1;
    }

    public async deleteByIdForUser(sessionId: string, userId: SessionUserId): Promise<number>
    {
        this.receive("deleteByIdForUser");

        const stored = this.sessionsById.get(InMemorySessionDriver.keyOf(sessionId));

        if (stored === undefined || this.isSameUser(stored.record.userId, userId) === false)
        {
            return 0;
        }

        this.sessionsById.delete(InMemorySessionDriver.keyOf(sessionId));

        return 1;
    }

    public async deleteForUser(userId: SessionUserId, exceptSessionId: string | null): Promise<number>
    {
        this.receive("deleteForUser");

        const sparedKey = exceptSessionId === null ? null : InMemorySessionDriver.keyOf(exceptSessionId);

        return this.deleteWhere((record) => this.isSameUser(record.userId, userId) && InMemorySessionDriver.keyOf(record.id) !== sparedKey);
    }

    public async deleteEverySession(): Promise<number>
    {
        this.receive("deleteEverySession");

        return this.deleteWhere(() => true);
    }

    /** Deletes due sessions a chunk at a time, as the database driver does, asking `shouldStop` between chunks. */
    public async deleteExpired(now: Instant, idleSince: Instant, shouldStop: () => boolean): Promise<number>
    {
        this.receive("deleteExpired");

        let deletedCount = 0;

        while (true)
        {
            const dueIds = [...this.sessionsById.values()]
                .filter((stored) => stored.record.expiresAt.isAfter(now) === false || stored.record.lastActivityAt.isAfter(idleSince) === false)
                .slice(0, this.pruneChunkSize)
                .map((stored) => stored.record.id);

            for (const dueId of dueIds)
            {
                this.sessionsById.delete(InMemorySessionDriver.keyOf(dueId));
            }

            deletedCount += dueIds.length;

            if (dueIds.length < this.pruneChunkSize || shouldStop())
            {
                return deletedCount;
            }
        }
    }

    public async acquireLock(
        sessionId: string,
        loadedTokenHash: string,
        lockOwner: string,
        now: Instant,
        until: Instant
    ): Promise<SessionLockOutcome>
    {
        this.receive("acquireLock");
        InMemorySessionDriver.requireLockOwner(lockOwner);

        const stored = this.fencedSession(sessionId, loadedTokenHash);

        if (stored === null || (stored.lockedUntil !== null && stored.lockedUntil.isAfter(now)))
        {
            return { outcome: "unavailable" };
        }

        this.sessionsById.set(InMemorySessionDriver.keyOf(sessionId), { record: stored.record, lockOwner: lockOwner.toLowerCase(), lockedUntil: until });

        return { outcome: "acquired", record: InMemorySessionDriver.copyOf(stored.record) };
    }

    public async releaseLock(sessionId: string, lockOwner: string): Promise<SessionLockRelease>
    {
        this.receive("releaseLock");
        InMemorySessionDriver.requireLockOwner(lockOwner);

        const stored = this.sessionsById.get(InMemorySessionDriver.keyOf(sessionId));

        if (stored === undefined || stored.lockOwner !== lockOwner.toLowerCase())
        {
            return { outcome: "not-held" };
        }

        this.sessionsById.set(InMemorySessionDriver.keyOf(sessionId), { record: stored.record, lockOwner: null, lockedUntil: null });

        return { outcome: "released" };
    }

    /** Records the call, then throws the failure scheduled for its verb, if one is. */
    private receive(verb: InMemorySessionDriverVerb): void
    {
        this.recordedCalls.push({ verb: verb });

        if (this.scheduledFailures.has(verb))
        {
            const failure = this.scheduledFailures.get(verb);

            this.scheduledFailures.delete(verb);

            throw failure;
        }
    }

    private findByTokenHash(tokenHash: string): StoredSession | null
    {
        for (const stored of this.sessionsById.values())
        {
            if (stored.record.tokenHash === tokenHash)
            {
                return stored;
            }
        }

        return null;
    }

    /** Refuses a lock owner the `lock_owner` column could not hold, as the server does: only a uuid. */
    private static requireLockOwner(lockOwner: string): void
    {
        if (InMemorySessionDriver.UUID_PATTERN.test(lockOwner) === false)
        {
            throw new Error(`invalid input syntax for type uuid: the lock owner ${JSON.stringify(lockOwner)} is not a uuid, which the lock_owner column refuses.`);
        }
    }

    /** The key a session is kept under: its id in lower case, since the `uuid` column matches an id in either case. */
    private static keyOf(sessionId: string): string
    {
        return sessionId.toLowerCase();
    }

    /** The stored session a request's write may change: only while it still holds the hash the request loaded it by. */
    private fencedSession(sessionId: string, loadedTokenHash: string): StoredSession | null
    {
        const stored = this.sessionsById.get(InMemorySessionDriver.keyOf(sessionId));

        return stored !== undefined && stored.record.tokenHash === loadedTokenHash ? stored : null;
    }

    private replace(stored: StoredSession, record: SessionRecord): void
    {
        this.sessionsById.set(InMemorySessionDriver.keyOf(record.id), { record: record, lockOwner: stored.lockOwner, lockedUntil: stored.lockedUntil });
    }

    private deleteWhere(isDeleted: (record: SessionRecord) => boolean): number
    {
        let deletedCount = 0;

        for (const stored of [...this.sessionsById.values()])
        {
            if (isDeleted(stored.record))
            {
                this.sessionsById.delete(InMemorySessionDriver.keyOf(stored.record.id));
                deletedCount += 1;
            }
        }

        return deletedCount;
    }

    /** The stored sessions among `sessionIds` that have not expired, in no promised order. */
    private liveRecordsAmong(sessionIds: readonly string[], now: Instant, idleSince: Instant): readonly SessionRecord[]
    {
        const records: SessionRecord[] = [];

        for (const sessionKey of new Set(sessionIds.map((sessionId) => InMemorySessionDriver.keyOf(sessionId))))
        {
            const stored = this.sessionsById.get(sessionKey);

            if (stored !== undefined && stored.record.expiresAt.isAfter(now) && stored.record.lastActivityAt.isAfter(idleSince))
            {
                records.push(stored.record);
            }
        }

        return records;
    }

    /** As the column compares: a `bigint` by its digits, a `uuid` whatever its case. */
    private isSameUser(storedUserId: SessionUserId | null, userId: SessionUserId): boolean
    {
        if (storedUserId === null)
        {
            return false;
        }

        return this.userIdType === SessionUserIdType.Uuid
            ? String(storedUserId).toLowerCase() === String(userId).toLowerCase()
            : String(storedUserId) === String(userId);
    }

    private static compareMostRecentlyUsedFirst(first: SessionRecord, second: SessionRecord): number
    {
        const activityOrder = second.lastActivityAt.toEpochMilliseconds() - first.lastActivityAt.toEpochMilliseconds();

        if (activityOrder !== 0)
        {
            return activityOrder;
        }

        return first.id < second.id ? -1 : first.id > second.id ? 1 : 0;
    }

    /** A record whose values are a fresh copy, as a read of a `jsonb` column gives. */
    private static copyOf(record: SessionRecord): SessionRecord
    {
        return { ...record, values: InMemorySessionDriver.copyOfValues(record.values) };
    }

    /**
     * A copy made the way a `jsonb` column round-trips a document, so an
     * own `__proto__` key seeded on purpose survives as data, as it does
     * through the database driver's JSON parsing.
     */
    private static copyOfValues(values: Readonly<Record<string, PlainDataValue>>): Readonly<Record<string, PlainDataValue>>
    {
        return JSON.parse(JSON.stringify(values)) as Readonly<Record<string, PlainDataValue>>;
    }
}
