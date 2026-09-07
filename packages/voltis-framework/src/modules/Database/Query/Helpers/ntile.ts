import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { WindowCall } from "@voltis/modules/Database/Query/Expressions/Internal/WindowCall";
import { WindowFunctionName } from "@voltis/modules/Database/Query/Ast/WindowFunctionName";
import type { WindowExpression } from "@voltis/modules/Database/Query/Expressions/WindowExpression";

/** `ntile($buckets)` — the row's bucket, 1-based; in the never-null set; needs `.over(...)`. */
export function ntile(buckets: number): WindowExpression<number, never, true, "ntile">
{
    if (Number.isSafeInteger(buckets) === false || buckets <= 0)
    {
        throw new QueryBuildError(`ntile() needs a positive integer bucket count — received ${String(buckets)}`);
    }

    return WindowCall.build<number, never, true, "ntile">(
        WindowFunctionName.Ntile,
        [{ kind: "bind", value: buckets, castTo: null }],
        null,
        { family: ColumnFamily.Numeric, decode: DeclaredDecode.None, isNeverNull: true },
        "ntile"
    );
}
