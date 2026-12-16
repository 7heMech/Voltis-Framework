import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { WindowCall } from "#voltis/modules/Database/Query/Expressions/Internal/WindowCall";
import { WindowFunctionName } from "#voltis/modules/Database/Query/Ast/WindowFunctionName";
import type { WindowExpression } from "#voltis/modules/Database/Query/Expressions/WindowExpression";

/** `rowNumber()` — an int8 rank decoded to `number` under the guard; in the never-null set; needs `.over(...)`. */
export function rowNumber(): WindowExpression<number, never, true, "rowNumber">
{
    return WindowCall.build<number, never, true, "rowNumber">(
        WindowFunctionName.RowNumber,
        [],
        null,
        { family: ColumnFamily.Numeric, decode: DeclaredDecode.Number, isNeverNull: true },
        "rowNumber"
    );
}
