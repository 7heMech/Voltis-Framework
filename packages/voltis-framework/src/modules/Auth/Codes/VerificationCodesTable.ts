import type { UserIdType } from "@voltis/modules/Auth/Enums/UserIdType";
import { UserIdReferenceColumn } from "@voltis/modules/Auth/Schema/UserIdReferenceColumn";
import { now } from "@voltis/modules/Database/Query/Helpers/now";
import { citext } from "@voltis/modules/Database/Schema/Helpers/citext";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";

/**
 * The declaration of the table of email verification codes. It is
 * declared at runtime because an app can name the table.
 */
export class VerificationCodesTable
{
    public static readonly displayName: string = "VerificationCodesTable";

    public static declare(tableName: string, userIdType: UserIdType)
    {
        return table(tableName, {
            id: uuid().primaryKey(),
            userId: UserIdReferenceColumn.declare(userIdType),

            // What the code proves, so a code made for one purpose is
            // never accepted for another.
            purpose: text(),

            // The address the code was mailed to. A code works only while
            // it is still its user's address.
            email: citext(),
            codeHash: text("code_hash"),
            failedAttempts: integer("failed_attempts").default(0),
            expiresAt: timestamptz(3, "expires_at"),
            createdAt: timestamptz(3, "created_at").default(now()),
        });
    }
}
