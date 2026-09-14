import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";
import { SqlFunctionName } from "@voltis/modules/Database/Query/Ast/SqlFunctionName";

/** `random()` — a float8 in [0, 1); in the never-null set. */
export function random(): NumericExpression<number, never, true, "random">
{
    return new NumericExpression<number, never, true, "random">({
        node: { kind: "function", name: SqlFunctionName.Random, arguments: [] },
        referencedAliases: [],
        family: ColumnFamily.Numeric,
        decode: DeclaredDecode.None,
        isNeverNull: true,
        defaultKey: "random",
    });
}
