import { Instant } from "#voltis/modules/DateTime/Instant";
import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import { SessionValueDomain } from "#voltis/modules/Session/Internal/SessionValueDomain";
import type { SessionCellReading } from "#voltis/modules/Session/Types/SessionCellReading";
import type { SessionOwnerReading } from "#voltis/modules/Session/Types/SessionOwnerReading";
import type { SessionRowReading } from "#voltis/modules/Session/Types/SessionRowReading";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";
import type { StoredSessionRow } from "#voltis/modules/Session/Types/StoredSessionRow";
import type { PlainDataValue } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";

/**
 * Judges every field of a stored session row against its domain, and
 * rebuilds the record field by field. A row comes from outside the
 * process: other code may have written it, or someone edited it by hand.
 *
 * It answers the first field it refuses rather than throwing, so one bad
 * row is a session that cannot be read, never a failed request. The
 * stored values are checked to be one object and left encoded: each is
 * decoded, and judged, only when it is read.
 */
export class SessionRowReader
{
    public static readonly displayName: string = "SessionRowReader";

    private static readonly UUID_PATTERN: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

    /** A SHA-512 digest in lowercase hex. */
    private static readonly TOKEN_HASH_PATTERN: RegExp = /^[0-9a-f]{128}$/u;

    private static readonly INTEGER_PATTERN: RegExp = /^-?[0-9]+$/u;

    public static read(row: StoredSessionRow, userIdType: SessionUserIdType): SessionRowReading
    {
        if (SessionRowReader.isUuid(row.id) === false)
        {
            return { outcome: "refused", field: "id" };
        }

        if (typeof row.tokenHash !== "string" || SessionRowReader.TOKEN_HASH_PATTERN.test(row.tokenHash) === false)
        {
            return { outcome: "refused", field: "token_hash" };
        }

        const userId = SessionRowReader.userIdOf(row.userId, userIdType);

        if (userId.outcome === "invalid")
        {
            return { outcome: "refused", field: "user_id" };
        }

        if (SessionRowReader.isValueDocument(row.payload) === false)
        {
            return { outcome: "refused", field: "payload" };
        }

        if (SessionRowReader.isTextOrNull(row.ipAddress) === false)
        {
            return { outcome: "refused", field: "ip_address" };
        }

        if (SessionRowReader.isTextOrNull(row.userAgent) === false)
        {
            return { outcome: "refused", field: "user_agent" };
        }

        const createdAt = SessionRowReader.instantOf(row.createdAtMs);
        const lastActivityAt = SessionRowReader.instantOf(row.lastActivityAtMs);
        const expiresAt = SessionRowReader.instantOf(row.expiresAtMs);

        if (createdAt.outcome === "invalid")
        {
            return { outcome: "refused", field: "created_at" };
        }

        if (lastActivityAt.outcome === "invalid")
        {
            return { outcome: "refused", field: "last_activity_at" };
        }

        if (expiresAt.outcome === "invalid")
        {
            return { outcome: "refused", field: "expires_at" };
        }

        return {
            outcome: "read",
            record: {
                id: row.id,
                tokenHash: row.tokenHash,
                userId: userId.value,
                values: row.payload,
                ipAddress: row.ipAddress,
                userAgent: row.userAgent,
                createdAt: createdAt.value,
                lastActivityAt: lastActivityAt.value,
                expiresAt: expiresAt.value,
            },
        };
    }

    /**
     * Judges a row read with its id and user alone, as `read()` judges a
     * whole row: the owner, or the first of the two fields that is not
     * what its column holds.
     */
    public static readOwner(row: { readonly id: unknown; readonly userId: unknown }, userIdType: SessionUserIdType): SessionOwnerReading
    {
        if (SessionRowReader.isUuid(row.id) === false)
        {
            return { outcome: "refused", field: "id" };
        }

        const userId = SessionRowReader.userIdOf(row.userId, userIdType);

        if (userId.outcome === "invalid")
        {
            return { outcome: "refused", field: "user_id" };
        }

        return { outcome: "read", owner: { id: row.id, userId: userId.value } };
    }

    public static isUuid(value: unknown): value is string
    {
        return typeof value === "string" && SessionRowReader.UUID_PATTERN.test(value);
    }

    /**
     * The row's user, `null` for a session with none. A `bigint` id must be
     * a whole number a JavaScript number holds exactly, and a `uuid` id a
     * uuid.
     */
    private static userIdOf(value: unknown, userIdType: SessionUserIdType): SessionCellReading<SessionUserId | null>
    {
        if (value === null)
        {
            return { outcome: "valid", value: null };
        }

        if (userIdType === SessionUserIdType.Uuid)
        {
            return SessionRowReader.isUuid(value) ? { outcome: "valid", value: value } : { outcome: "invalid" };
        }

        if (typeof value !== "string" || SessionRowReader.INTEGER_PATTERN.test(value) === false)
        {
            return { outcome: "invalid" };
        }

        const userId = Number(value);

        return Number.isSafeInteger(userId) ? { outcome: "valid", value: userId } : { outcome: "invalid" };
    }

    private static isValueDocument(value: unknown): value is Readonly<Record<string, PlainDataValue>>
    {
        return typeof value === "object" && value !== null && Array.isArray(value) === false;
    }

    private static isTextOrNull(value: unknown): value is string | null
    {
        return value === null || typeof value === "string";
    }

    /**
     * A time read as epoch milliseconds in text. It is invalid when the
     * stored time was not finite, which arrives as NULL, or is past what an
     * `Instant` can hold.
     */
    private static instantOf(epochMillisecondsText: unknown): SessionCellReading<Instant>
    {
        if (typeof epochMillisecondsText !== "string" || SessionRowReader.INTEGER_PATTERN.test(epochMillisecondsText) === false)
        {
            return { outcome: "invalid" };
        }

        const epochMilliseconds = Number(epochMillisecondsText);

        if (Number.isSafeInteger(epochMilliseconds) === false
            || Math.abs(epochMilliseconds) > SessionValueDomain.MAXIMUM_EPOCH_MS)
        {
            return { outcome: "invalid" };
        }

        return { outcome: "valid", value: Instant.fromEpochMilliseconds(epochMilliseconds) };
    }
}
