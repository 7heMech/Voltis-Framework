import { AggregateCall } from "@voltis/modules/Database/Query/Expressions/Internal/AggregateCall";
import { AggregateName } from "@voltis/modules/Database/Query/Ast/AggregateName";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { LensCast } from "@voltis/modules/Database/Query/Expressions/Internal/LensCast";
import type { AggregateOf } from "@voltis/modules/Database/Query/Expressions/Types/AggregateLens";
import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";

/** `bool_and(condition)` — nullable (no rows → NULL), landing under `boolAnd`. */
export function boolAnd<Refs extends string>(
    condition: BooleanExpression<Refs, boolean>
): AggregateOf<"boolean", boolean | null, Refs, false, "boolAnd">
{
    return LensCast.narrow(AggregateCall.build(
        AggregateName.BoolAnd,
        condition,
        { family: ColumnFamily.Boolean, decode: DeclaredDecode.None, isNeverNull: false },
        "boolAnd"
    ));
}
