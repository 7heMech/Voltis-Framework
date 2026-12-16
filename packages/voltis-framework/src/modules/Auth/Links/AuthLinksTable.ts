import type { UserIdType } from "#voltis/modules/Auth/Enums/UserIdType";
import { UserIdReferenceColumn } from "#voltis/modules/Auth/Schema/UserIdReferenceColumn";
import { now } from "#voltis/modules/Database/Query/Helpers/now";
import { citext } from "#voltis/modules/Database/Schema/Helpers/citext";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import { uuid } from "#voltis/modules/Database/Schema/Helpers/uuid";

/**
 * The declaration of a table of mailed links. The reset links and the
 * magic links each have a table of this one shape. It is declared at
 * runtime because an app can name each table.
 */
export class AuthLinksTable
{
    public static readonly displayName: string = "AuthLinksTable";

    public static declare(tableName: string, userIdType: UserIdType)
    {
        return table(tableName, {
            id: uuid().primaryKey(),
            userId: UserIdReferenceColumn.declare(userIdType),

            // The address the link was mailed to. A link works only while
            // it is still its user's address.
            email: citext(),
            tokenHash: text("token_hash"),
            expiresAt: timestamptz(3, "expires_at"),
            createdAt: timestamptz(3, "created_at").default(now()),
        });
    }
}
