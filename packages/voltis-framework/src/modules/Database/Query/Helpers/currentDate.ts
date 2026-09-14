import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { SqlFunctionName } from "@voltis/modules/Database/Query/Ast/SqlFunctionName";
import { TemporalExpression } from "@voltis/modules/Database/Query/Expressions/TemporalExpression";
import { TemporalKind } from "@voltis/modules/Database/Schema/Types/TemporalKind";
import type { LocalDate } from "@voltis/modules/DateTime/LocalDate";

/** `current_date` — the session's date; in the never-null set. */
export function currentDate(): TemporalExpression<LocalDate, never, true, "currentDate">
{
    return new TemporalExpression<LocalDate, never, true, "currentDate">(
        {
            node: { kind: "function", name: SqlFunctionName.CurrentDate, arguments: [] },
            referencedAliases: [],
            family: ColumnFamily.Temporal,
            decode: DeclaredDecode.None,
            isNeverNull: true,
            defaultKey: "currentDate",
        },
        TemporalKind.LocalDate
    );
}
