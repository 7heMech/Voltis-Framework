import type { UserIdType } from "#voltis/modules/Auth/Enums/UserIdType";
import { UserIdReferenceColumn } from "#voltis/modules/Auth/Schema/UserIdReferenceColumn";
import { now } from "#voltis/modules/Database/Query/Helpers/now";
import { citext } from "#voltis/modules/Database/Schema/Helpers/citext";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import { uuid } from "#voltis/modules/Database/Schema/Helpers/uuid";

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

            // The address the code is mailed to. A code for the account's
            // own address works only while it is still that address. A
            // row for a change of address holds the address the change
            // is to, and a cancelled change's row holds none.
            email: citext().nullable(),

            // The code's hash, or none: a change of address is written
            // before its code is made, and neither a cancelled change
            // nor a row whose email could not be sent keeps one.
            codeHash: text("code_hash").nullable(),
            failedAttempts: integer("failed_attempts").default(0),

            // When the code stops working, or none while the row has no
            // code.
            expiresAt: timestamptz(3, "expires_at").nullable(),

            // When the email that carries the code could not be sent, or
            // none. Such a row is kept, with no code, so that a page can
            // say what happened.
            sendFailedAt: timestamptz(3, "send_failed_at").nullable(),

            // When the row was written, which for a change of address is
            // when its code was asked for. It is never rewritten: a new
            // code for a change is a new row.
            createdAt: timestamptz(3, "created_at").default(now()),
        });
    }
}
