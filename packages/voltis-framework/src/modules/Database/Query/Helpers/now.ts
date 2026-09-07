import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { SqlFunctionName } from "@voltis/modules/Database/Query/Ast/SqlFunctionName";
import { TemporalExpression } from "@voltis/modules/Database/Query/Expressions/TemporalExpression";
import { TemporalKind } from "@voltis/modules/Database/Schema/Types/TemporalKind";
import type { Instant } from "@voltis/modules/DateTime/Instant";

/** `now()` — the transaction's start instant; in the never-null set; the canonical expression default. */
export function now(): TemporalExpression<Instant, never, true, "now">
{
    return new TemporalExpression<Instant, never, true, "now">(
        {
            node: { kind: "function", name: SqlFunctionName.Now, arguments: [] },
            referencedAliases: [],
            family: ColumnFamily.Temporal,
            decode: DeclaredDecode.None,
            isNeverNull: true,
            defaultKey: "now",
        },
        TemporalKind.Instant
    );
}
