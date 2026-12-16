import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import type { FragmentInterpolation } from "#voltis/modules/Database/Query/Expressions/Types/FragmentInterpolation";
import { or } from "#voltis/modules/Database/Query/Helpers/or";
import { sql } from "#voltis/modules/Database/Query/Helpers/sql";
import type { Instant } from "#voltis/modules/DateTime/Instant";
import type { SessionDriver } from "#voltis/modules/Session/Contracts/SessionDriver";
import { SessionRowReader } from "#voltis/modules/Session/Drivers/Database/SessionRowReader";
import { SessionSchemaSql } from "#voltis/modules/Session/Drivers/Database/SessionSchemaSql";
import { SessionTable } from "#voltis/modules/Session/Drivers/Database/SessionTable";
import { SessionTableInspector } from "#voltis/modules/Session/Drivers/Database/SessionTableInspector";
import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import { SessionTableMismatchError } from "#voltis/modules/Session/Errors/SessionTableMismatchError";
import { SessionTableMissingError } from "#voltis/modules/Session/Errors/SessionTableMissingError";
import type { DeclaredSessionTable } from "#voltis/modules/Session/Types/DeclaredSessionTable";
import type { SessionFindOutcome } from "#voltis/modules/Session/Types/SessionFindOutcome";
import type { SessionLockOutcome, SessionLockRelease } from "#voltis/modules/Session/Types/SessionLockOutcome";
import type { SessionOwner } from "#voltis/modules/Session/Types/SessionOwner";
import type { SessionRecord } from "#voltis/modules/Session/Types/SessionRecord";
import type { SessionSave } from "#voltis/modules/Session/Types/SessionSave";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";
import type { SessionWriteOutcome } from "#voltis/modules/Session/Types/SessionWriteOutcome";
import type { PlainDataValue } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";

/**
 * Sessions in a Postgres table, through the query builder.
 *
 * Every statement goes through the connection's pinned write view: a
 * replica can lag behind a save, and a request must find the session the
 * request before it stored. Nothing here uses the unit of work, and each
 * write a request makes is one statement, so its save needs no transaction.
 *
 * A session's values are stored as one `jsonb` document, keyed by each
 * value's stored key. A save rewrites only the keys the request removed or
 * changed, in the statement itself, so two requests that change different
 * keys at once both keep their changes.
 *
 * TODO: the values are stored as plain JSON, readable by anyone who can
 * read the table. Encrypting them, which would also detect a row edited
 * by hand, is planned.
 */
export class DatabaseSessionDriver implements SessionDriver
{
    public static readonly displayName: string = "DatabaseSessionDriver";

    /** Postgres's SQLSTATE for a table that does not exist. */
    private static readonly UNDEFINED_TABLE_SQL_STATE: string = "42P01";

    /** How many expired rows one prune statement deletes. */
    private static readonly PRUNE_CHUNK_SIZE: number = 5_000;

    private readonly sessions: DeclaredSessionTable;

    private readonly inspector: SessionTableInspector;

    public constructor(
        private readonly connection: DatabaseConnection,
        private readonly tableName: string,
        private readonly userIdType: SessionUserIdType
    )
    {
        this.sessions = SessionTable.declare(tableName, userIdType);
        this.inspector = new SessionTableInspector(connection, tableName, userIdType);
    }

    public async requireReady(): Promise<void>
    {
        const tableState = await this.inspector.inspect();

        if (tableState.state === "absent")
        {
            throw new SessionTableMissingError(this.tableName);
        }

        if (tableState.state === "mismatched" || tableState.state === "not-a-table")
        {
            throw new SessionTableMismatchError(tableState, SessionSchemaSql.userIdColumnTypeOf(this.userIdType));
        }
    }

    public async find(tokenHash: string): Promise<SessionFindOutcome>
    {
        const sessions = this.sessions;
        const row = await this.translatingMissingTableError(async () => await this.storedRows()
            .where(sessions.tokenHash.eq(tokenHash))
            .first());

        if (row === null)
        {
            return { outcome: "none" };
        }

        const reading = SessionRowReader.read(row, this.userIdType);

        return reading.outcome === "read"
            ? { outcome: "found", record: reading.record }
            : { outcome: "unreadable", field: reading.field };
    }

    public async create(record: SessionRecord): Promise<void>
    {
        await this.translatingMissingTableError(async () => await this.connection.write.insert(this.sessions).values({
            id: record.id,
            tokenHash: record.tokenHash,
            userId: DatabaseSessionDriver.nullableUserIdCellOf(record.userId),
            payload: record.values,
            ipAddress: record.ipAddress,
            userAgent: record.userAgent,
            createdAt: record.createdAt,
            lastActivityAt: record.lastActivityAt,
            expiresAt: record.expiresAt,
            lockOwner: null,
            lockedUntil: null,
        }).execute());
    }

    /**
     * One statement. The removed keys are bound as one array and the changed
     * values as one document, so the statement's text is the same however
     * many keys a request changed.
     */
    public async save(change: SessionSave): Promise<SessionWriteOutcome>
    {
        const sessions = this.sessions;
        const removedKeys: string[] = [...change.removedKeys];
        const changedValues: Record<string, PlainDataValue> = { ...change.changedValues };

        const changedCount = await this.translatingMissingTableError(async () => await this.connection.write.update(sessions)
            .set({
                payload: sql<Record<string, PlainDataValue>>`(${sessions.payload} - ${removedKeys}::text[]) || ${changedValues}::jsonb`,
                lastActivityAt: change.lastActivityAt,
                ipAddress: change.ipAddress,
                userAgent: change.userAgent,
                ...(change.token.change === "unchanged" ? {} : { tokenHash: change.token.tokenHash }),
                ...(change.user.change === "unchanged" ? {} : { userId: DatabaseSessionDriver.nullableUserIdCellOf(change.user.userId) }),
                ...(change.deadline.change === "unchanged" ? {} : { expiresAt: change.deadline.expiresAt }),
            })
            .where(sessions.id.eq(change.sessionId))
            .where(sessions.tokenHash.eq(change.loadedTokenHash))
            .execute());

        return DatabaseSessionDriver.writeOutcomeOf(changedCount);
    }

    public async touch(
        sessionId: string,
        loadedTokenHash: string,
        activity: { readonly at: Instant; readonly ipAddress: string | null; readonly userAgent: string | null }
    ): Promise<SessionWriteOutcome>
    {
        const sessions = this.sessions;
        const changedCount = await this.translatingMissingTableError(async () => await this.connection.write.update(sessions)
            .set({ lastActivityAt: activity.at, ipAddress: activity.ipAddress, userAgent: activity.userAgent })
            .where(sessions.id.eq(sessionId))
            .where(sessions.tokenHash.eq(loadedTokenHash))
            .execute());

        return DatabaseSessionDriver.writeOutcomeOf(changedCount);
    }

    /** A row the reader refuses is left out: one bad row never hides a user's other sessions. */
    public async listForUser(userId: SessionUserId, now: Instant, idleSince: Instant): Promise<readonly SessionRecord[]>
    {
        const sessions = this.sessions;
        const rows = await this.translatingMissingTableError(async () => await this.storedRows()
            .where(sessions.userId.eq(DatabaseSessionDriver.userIdCellOf(userId)))
            .where(sessions.expiresAt.gt(now))
            .where(sessions.lastActivityAt.gt(idleSince))
            .orderBy(sessions.lastActivityAt.desc(), sessions.id.asc())
            .get());
        const records: SessionRecord[] = [];

        for (const row of rows)
        {
            const reading = SessionRowReader.read(row, this.userIdType);

            if (reading.outcome === "read")
            {
                records.push(reading.record);
            }
        }

        return records;
    }

    /** A row the reader refuses is left out, so its session is answered as not live. */
    public async findLiveOwnersByIds(sessionIds: readonly string[], now: Instant, idleSince: Instant): Promise<readonly SessionOwner[]>
    {
        if (sessionIds.length === 0)
        {
            return [];
        }

        const sessions = this.sessions;
        const rows = await this.translatingMissingTableError(async () => await this.connection.write.from(sessions)
            .select(sessions.id, sessions.userId)
            .where(sessions.id.in(sessionIds))
            .where(sessions.expiresAt.gt(now))
            .where(sessions.lastActivityAt.gt(idleSince))
            .get());
        const owners: SessionOwner[] = [];

        for (const row of rows)
        {
            const reading = SessionRowReader.readOwner(row, this.userIdType);

            if (reading.outcome === "read")
            {
                owners.push(reading.owner);
            }
        }

        return owners;
    }

    /** A row the reader refuses is left out, so its session is answered as not live. */
    public async findLiveByIds(sessionIds: readonly string[], now: Instant, idleSince: Instant): Promise<readonly SessionRecord[]>
    {
        if (sessionIds.length === 0)
        {
            return [];
        }

        const sessions = this.sessions;
        const rows = await this.translatingMissingTableError(async () => await this.storedRows()
            .where(sessions.id.in(sessionIds))
            .where(sessions.expiresAt.gt(now))
            .where(sessions.lastActivityAt.gt(idleSince))
            .get());
        const records: SessionRecord[] = [];

        for (const row of rows)
        {
            const reading = SessionRowReader.read(row, this.userIdType);

            if (reading.outcome === "read")
            {
                records.push(reading.record);
            }
        }

        return records;
    }

    public async deleteById(sessionId: string): Promise<number>
    {
        const sessions = this.sessions;

        return await this.translatingMissingTableError(async () => await this.connection.write.delete(sessions)
            .where(sessions.id.eq(sessionId))
            .execute());
    }

    /**
     * One conditional DELETE, so the row's ID and its lease are judged
     * in the statement that deletes it: no other request can rotate the
     * ID or take the lease between the check and the deletion.
     */
    public async deleteUnlessReplacedOrLocked(
        sessionId: string,
        loadedTokenHash: string,
        ownLockOwner: string | null,
        now: Instant
    ): Promise<number>
    {
        const sessions = this.sessions;
        const hasNoLiveLease = or(sessions.lockedUntil.isNull(), sessions.lockedUntil.lte(now));

        return await this.translatingMissingTableError(async () => await this.connection.write.delete(sessions)
            .where(sessions.id.eq(sessionId))
            .where(sessions.tokenHash.eq(loadedTokenHash))
            .where(ownLockOwner === null ? hasNoLiveLease : or(hasNoLiveLease, sessions.lockOwner.eq(ownLockOwner)))
            .execute());
    }

    public async deleteByIdForUser(sessionId: string, userId: SessionUserId): Promise<number>
    {
        const sessions = this.sessions;

        return await this.translatingMissingTableError(async () => await this.connection.write.delete(sessions)
            .where(sessions.id.eq(sessionId))
            .where(sessions.userId.eq(DatabaseSessionDriver.userIdCellOf(userId)))
            .execute());
    }

    public async deleteForUser(userId: SessionUserId, exceptSessionId: string | null): Promise<number>
    {
        const sessions = this.sessions;
        const ofUser = this.connection.write.delete(sessions)
            .where(sessions.userId.eq(DatabaseSessionDriver.userIdCellOf(userId)));
        const deletion = exceptSessionId === null ? ofUser : ofUser.where(sessions.id.ne(exceptSessionId));

        return await this.translatingMissingTableError(async () => await deletion.execute());
    }

    public async deleteEverySession(): Promise<number>
    {
        return await this.translatingMissingTableError(
            async () => await this.connection.write.delete(this.sessions).allowUnrestricted().execute()
        );
    }

    /**
     * Each chunk is a statement of its own, outside any transaction, so a
     * prune that stops partway leaves fewer rows for the next one.
     */
    public async deleteExpired(now: Instant, idleSince: Instant, shouldStop: () => boolean): Promise<number>
    {
        const sessions = this.sessions;
        let deletedCount = 0;

        while (true)
        {
            const dueIds = this.connection.write.from(sessions)
                .select(sessions.id)
                .where(or(sessions.expiresAt.lte(now), sessions.lastActivityAt.lte(idleSince)))
                .limit(DatabaseSessionDriver.PRUNE_CHUNK_SIZE)
                .single();
                
            const chunkCount = await this.translatingMissingTableError(
                async () => await this.connection.write.delete(sessions).where(sessions.id.in(dueIds)).execute()
            );

            deletedCount += chunkCount;

            if (chunkCount < DatabaseSessionDriver.PRUNE_CHUNK_SIZE || shouldStop())
            {
                return deletedCount;
            }
        }
    }

    /**
     * One conditional UPDATE: it takes the lease only where none is held, or
     * the one held has lapsed, and hands back the row as stored at that
     * moment, so the holder works on what the last holder saved.
     */
    public async acquireLock(
        sessionId: string,
        loadedTokenHash: string,
        lockOwner: string,
        now: Instant,
        until: Instant
    ): Promise<SessionLockOutcome>
    {
        const sessions = this.sessions;
        const row = await this.translatingMissingTableError(async () => await this.connection.write.update(sessions)
            .set({ lockOwner: lockOwner, lockedUntil: until })
            .where(sessions.id.eq(sessionId))
            .where(sessions.tokenHash.eq(loadedTokenHash))
            .where(or(sessions.lockedUntil.isNull(), sessions.lockedUntil.lte(now)))
            .returning(
                sessions.id,
                sessions.tokenHash,
                sessions.userId,
                sessions.payload,
                sessions.ipAddress,
                sessions.userAgent,
                DatabaseSessionDriver.epochMillisecondsTextOf(sessions.createdAt).as("createdAtMs"),
                DatabaseSessionDriver.epochMillisecondsTextOf(sessions.lastActivityAt).as("lastActivityAtMs"),
                DatabaseSessionDriver.epochMillisecondsTextOf(sessions.expiresAt).as("expiresAtMs")
            )
            .first());

        if (row === null)
        {
            return { outcome: "unavailable" };
        }

        const reading = SessionRowReader.read(row, this.userIdType);

        return reading.outcome === "read" ? { outcome: "acquired", record: reading.record } : { outcome: "unavailable" };
    }

    public async releaseLock(sessionId: string, lockOwner: string): Promise<SessionLockRelease>
    {
        const sessions = this.sessions;
        const releasedCount = await this.translatingMissingTableError(async () => await this.connection.write.update(sessions)
            .set({ lockOwner: null, lockedUntil: null })
            .where(sessions.id.eq(sessionId))
            .where(sessions.lockOwner.eq(lockOwner))
            .execute());

        return releasedCount === 1 ? { outcome: "released" } : { outcome: "not-held" };
    }

    /** The SELECT every read of a whole row shares. */
    private storedRows()
    {
        const sessions = this.sessions;

        return this.connection.write.from(sessions).select(
            sessions.id,
            sessions.tokenHash,
            sessions.userId,
            sessions.payload,
            sessions.ipAddress,
            sessions.userAgent,
            DatabaseSessionDriver.epochMillisecondsTextOf(sessions.createdAt).as("createdAtMs"),
            DatabaseSessionDriver.epochMillisecondsTextOf(sessions.lastActivityAt).as("lastActivityAtMs"),
            DatabaseSessionDriver.epochMillisecondsTextOf(sessions.expiresAt).as("expiresAtMs")
        );
    }

    /**
     * A time as epoch milliseconds in text, or NULL when it is not finite.
     * Read this way a stored time that no `Instant` can hold reaches the row
     * reader, which refuses the row, where the column's own decode would
     * throw inside the builder.
     */
    private static epochMillisecondsTextOf(column: FragmentInterpolation)
    {
        return sql<string | null>`case
            when isfinite(${column}) then round(extract(epoch from ${column}) * 1000)::bigint::text
        end`;
    }

    /** A `bigint` id is sent as its digits, which is how its column reads it back. */
    private static userIdCellOf(userId: SessionUserId): string
    {
        return String(userId);
    }

    private static nullableUserIdCellOf(userId: SessionUserId | null): string | null
    {
        return userId === null ? null : DatabaseSessionDriver.userIdCellOf(userId);
    }

    private static writeOutcomeOf(changedCount: number): SessionWriteOutcome
    {
        return changedCount === 1 ? { outcome: "applied" } : { outcome: "superseded" };
    }

    private async translatingMissingTableError<ResultType>(work: () => Promise<ResultType>): Promise<ResultType>
    {
        try
        {
            return await work();
        }
        catch (failure)
        {
            if (failure instanceof QueryExecutionError && failure.sqlState === DatabaseSessionDriver.UNDEFINED_TABLE_SQL_STATE)
            {
                throw new SessionTableMissingError(this.tableName, { cause: failure });
            }

            throw failure;
        }
    }
}
