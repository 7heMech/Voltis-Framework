import { DecodedServerText } from "@voltis/modules/Database/Drivers/DecodedServerText";
import { JsonNumberText } from "@voltis/modules/Database/Drivers/JsonNumberText";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * A key cell of a row the table returned, in the form the unit of work
 * keeps for it and sends to find the row again, when the driver could
 * not decode the stored value whole (`DecodedServerText`): an array is
 * the server's text for it, which the server reads back as that array,
 * and a JSON document is its text parsed again with every key kept and
 * each number a JavaScript number cannot hold kept as its text
 * (`JsonNumberText.parseExactly()`), which binds as the document the row
 * stores. Either is the unit of
 * work's own: a key's cells and a relation load's binds, never a value
 * it hands out, since the decoder stripped the document's keys for
 * that reason.
 */
export class StoredCellForm
{
    public static readonly displayName: string = "StoredCellForm";

    /** The exact form of `cell`, or `null` when the decoded cell is the stored value whole. */
    public static exactFormOf(cell: DatabaseValue, sqlType: string): DatabaseValue | null
    {
        const serverText = DecodedServerText.serverTextOf(cell);

        if (serverText === null)
        {
            return null;
        }

        return sqlType === "json" || sqlType === "jsonb" ? JsonNumberText.parseExactly(serverText) as DatabaseValue : serverText;
    }
}
