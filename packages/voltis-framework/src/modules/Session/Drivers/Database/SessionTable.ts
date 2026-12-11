import { bigint } from "#voltis/modules/Database/Schema/Helpers/bigint";
import { jsonb } from "#voltis/modules/Database/Schema/Helpers/jsonb";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import { uuid } from "#voltis/modules/Database/Schema/Helpers/uuid";
import { SessionSchemaSql } from "#voltis/modules/Session/Drivers/Database/SessionSchemaSql";
import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import type { PlainDataValue } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";

/**
 * The session table's declaration. It is declared at runtime because an
 * app can name the table and choose the type of its `user_id` column.
 */
export class SessionTable
{
    public static readonly displayName: string = "SessionTable";

    public static declare(tableName: string, userIdType: SessionUserIdType)
    {
        return table(tableName, {
            id: uuid().primaryKey(),
            tokenHash: text("token_hash"),
            userId: SessionTable.userIdColumn(userIdType),
            payload: jsonb<Record<string, PlainDataValue>>(),
            ipAddress: text("ip_address").nullable(),
            userAgent: text("user_agent").nullable(),
            createdAt: timestamptz(3, "created_at"),
            lastActivityAt: timestamptz(3, "last_activity_at"),
            expiresAt: timestamptz(3, "expires_at"),
            lockOwner: uuid("lock_owner").nullable(),
            lockedUntil: timestamptz(3, "locked_until").nullable(),
        });
    }

    /**
     * A plain `bigint()` reads back as a string, and a `uuid()` is one, so
     * the row reader judges the value either way: a decode declared on the
     * column would throw inside the builder on a value it could not carry,
     * before the reader saw the row.
     */
    private static userIdColumn(userIdType: SessionUserIdType)
    {
        const bigintColumn = bigint(SessionSchemaSql.USER_ID_COLUMN).nullable();

        if (userIdType === SessionUserIdType.Bigint)
        {
            return bigintColumn;
        }

        // Both columns hold a string in TypeScript, so the uuid declaration
        // is given the bigint one's type: the two tables then share one
        // type, while the declaration the builder judges values by stays a
        // uuid's.
        return uuid(SessionSchemaSql.USER_ID_COLUMN).nullable() as unknown as typeof bigintColumn;
    }
}
