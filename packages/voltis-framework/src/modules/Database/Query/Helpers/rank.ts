import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { WindowCall } from "@voltis/modules/Database/Query/Expressions/Internal/WindowCall";
import { WindowFunctionName } from "@voltis/modules/Database/Query/Ast/WindowFunctionName";
import type { WindowExpression } from "@voltis/modules/Database/Query/Expressions/WindowExpression";

/** `rank()` — an int8 rank decoded to `number` under the guard; in the never-null set; needs `.over(...)`. */
export function rank(): WindowExpression<number, never, true, "rank">
{
    return WindowCall.build<number, never, true, "rank">(
        WindowFunctionName.Rank,
        [],
        null,
        { family: ColumnFamily.Numeric, decode: DeclaredDecode.Number, isNeverNull: true },
        "rank"
    );
}
