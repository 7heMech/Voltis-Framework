import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import type { MailRecipientLists } from "@voltis/modules/Mail/Types/MailRecipientLists";

/**
 * The mail history table's declaration. It is declared at runtime
 * because an app can name the table.
 */
export class MailHistoryTable
{
    public static readonly displayName: string = "MailHistoryTable";

    public static declare(tableName: string)
    {
        return table(tableName, {
            id: uuid().primaryKey(),
            messageId: text("message_id"),
            mailer: text(),
            status: text(),
            mailClass: text("mail_class").nullable(),
            subject: text().nullable(),
            sender: text().nullable(),
            recipients: jsonb<MailRecipientLists>(),
            attempts: integer(),
            error: text().nullable(),
            recordedAt: timestamptz(3, "recorded_at"),
        });
    }
}
