import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { FamilyExpressionFactory } from "@voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";
import { SqlFunctionName } from "@voltis/modules/Database/Query/Ast/SqlFunctionName";
import { TsQueryExpression } from "@voltis/modules/Database/Query/Expressions/TsQueryExpression";
import { TsQueryParser } from "@voltis/modules/Database/Query/Ast/TsQueryParser";
import type { TsVectorExpression } from "@voltis/modules/Database/Query/Expressions/TsVectorExpression";

/** `ts_rank_cd(vector, query)` — a search-text query parses under the vector's configuration; lands under `tsRankCd`. */
export function tsRankCd<Refs extends string, OtherRefs extends string = never>(
    vector: TsVectorExpression<unknown, Refs, boolean>,
    query: string | TsQueryExpression<OtherRefs>
): NumericExpression<number, Refs | OtherRefs, false, "tsRankCd">
{
    FamilyExpressionFactory.requireUnencrypted("tsRankCd()", [vector]);

    const queryExpression = query instanceof TsQueryExpression
        ? query
        : TsQueryExpression.parse(TsQueryParser.WebSearch, vector.configuration, query);

    return new NumericExpression<number, Refs | OtherRefs, false, "tsRankCd">({
        node: { kind: "function", name: SqlFunctionName.TsRankCd, arguments: [vector.node, queryExpression.node] },
        referencedAliases: Expression.mergeAliases(vector.referencedAliases, queryExpression.referencedAliases),
        family: ColumnFamily.Numeric,
        decode: DeclaredDecode.None,
        isNeverNull: false,
        defaultKey: "tsRankCd",
    });
}
