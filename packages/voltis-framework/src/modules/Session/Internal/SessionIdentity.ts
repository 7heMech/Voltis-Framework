import type { Instant } from "#voltis/modules/DateTime/Instant";
import type { SessionInvalidationRequest } from "#voltis/modules/Session/Types/SessionInvalidationRequest";
import type { SessionRecord } from "#voltis/modules/Session/Types/SessionRecord";
import type { SessionUserChange } from "#voltis/modules/Session/Types/SessionUserChange";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";

/**
 * Who one request's session is: the stored session it loaded, if any,
 * and what the request has asked to change about it. Like the values in
 * `SessionState`, nothing here reaches the store: the request's one save
 * reads the changes from it.
 *
 * Its getters answer what application code should see right now, with
 * the request's own changes applied: an attached user is the session's
 * user at once, and an invalidated session has no id and no user.
 */
export class SessionIdentity
{
    public static readonly displayName: string = "SessionIdentity";

    private rotationRequested: boolean = false;

    private invalidationRequest: SessionInvalidationRequest = "not-requested";

    private userChange: SessionUserChange = { change: "unchanged" };

    /** `storedRecord` is the stored session the request loaded, or `null` when it loaded none. */
    public constructor(private storedRecord: SessionRecord | null) {}

    /** The stored session's id, or `null` when none is stored or it was invalidated. */
    public get id(): string | null
    {
        return this.liveRecord()?.id ?? null;
    }

    public get userId(): SessionUserId | null
    {
        if (this.userChange.change === "set")
        {
            return this.userChange.userId;
        }

        return this.liveRecord()?.userId ?? null;
    }

    public get createdAt(): Instant | null
    {
        return this.liveRecord()?.createdAt ?? null;
    }

    public get lastActivityAt(): Instant | null
    {
        return this.liveRecord()?.lastActivityAt ?? null;
    }

    public get expiresAt(): Instant | null
    {
        return this.liveRecord()?.expiresAt ?? null;
    }

    /** Asks for a new ID at the save. A session not yet stored gets a fresh one anyway. */
    public requestRotation(): void
    {
        this.rotationRequested = true;
    }

    /** Makes `userId` the session's user, which also rotates its ID. */
    public attachUser(userId: SessionUserId): void
    {
        this.userChange = { change: "set", userId: userId };
        this.rotationRequested = true;
    }

    /** Removes the session's user, which also rotates its ID. */
    public detachUser(): void
    {
        this.userChange = { change: "set", userId: null };
        this.rotationRequested = true;
    }

    /**
     * Discards the stored session: the save deletes its row, and what the
     * request does to the session afterwards belongs to a new one.
     */
    public invalidate(): void
    {
        if (this.storedRecord !== null)
        {
            this.invalidationRequest = "unconditional";
        }

        this.userChange = { change: "unchanged" };
        this.rotationRequested = false;
    }

    /**
     * Discards the stored session as `invalidate()` does, except that
     * the save deletes its row only while the row still holds the ID
     * the request loaded it by and no other request holds its lock. A
     * session the request already invalidated stays invalidated without
     * that condition.
     */
    public invalidateUnlessReplacedOrLocked(): void
    {
        if (this.storedRecord !== null && this.invalidationRequest === "not-requested")
        {
            this.invalidationRequest = "unless-replaced-or-locked";
        }

        this.userChange = { change: "unchanged" };
        this.rotationRequested = false;
    }

    /** The stored session as loaded, whatever the request has asked to change. `null` when it loaded none. */
    public get loadedRecord(): SessionRecord | null
    {
        return this.storedRecord;
    }

    /** Whether the request invalidated the stored session it loaded, on either condition. */
    public get wasInvalidated(): boolean
    {
        return this.invalidationRequest !== "not-requested";
    }

    /** Whether the request asked for the stored session to be deleted, and on what condition. */
    public get invalidation(): SessionInvalidationRequest
    {
        return this.invalidationRequest;
    }

    public get isRotationRequested(): boolean
    {
        return this.rotationRequested;
    }

    /** The user the request asked the session to have, or that it asked for no change. */
    public get requestedUser(): SessionUserChange
    {
        return this.userChange;
    }

    /** Replaces the loaded session with a fresher read of the same row, as taking its lock gives. */
    public refreshLoadedRecord(record: SessionRecord): void
    {
        this.storedRecord = record;
    }

    private liveRecord(): SessionRecord | null
    {
        return this.wasInvalidated ? null : this.storedRecord;
    }
}
