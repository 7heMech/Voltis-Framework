import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { BindNodes } from "@voltis/modules/Database/Query/Expressions/Internal/BindNodes";
import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { FamilyExpressionFactory } from "@voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import { LensCast } from "@voltis/modules/Database/Query/Expressions/Internal/LensCast";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SqlFunctionName } from "@voltis/modules/Database/Query/Ast/SqlFunctionName";
import type { AlternativeFamily, AlternativeRefs, AlternativeType } from "@voltis/modules/Database/Query/Expressions/Types/Alternatives";
import type { AnyExpression } from "@voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { OperatorsForFamily } from "@voltis/modules/Database/Query/Expressions/Types/OperatorsForFamily";

/** `greatest(a, b, …)` — the largest, NULL only when every argument is; carries the family surface of its first expression argument. */
export function greatest<Alternatives extends readonly unknown[]>(
    ...alternatives: Alternatives
): OperatorsForFamily<AlternativeFamily<Alternatives>, AlternativeType<Alternatives[number]>, AlternativeRefs<Alternatives[number]>, false>
{
    if (alternatives.length === 0)
    {
        throw new QueryBuildError("greatest() needs at least one argument");
    }

    FamilyExpressionFactory.requireUnencrypted("greatest()", alternatives);

    const source = alternatives.find((alternative): alternative is AnyExpression => alternative instanceof Expression) ?? null;
    const argumentNodes: ExpressionNode[] = alternatives.map((alternative) =>
        alternative instanceof Expression ? alternative.node : BindNodes.plain(alternative)
    );
    
    const parts = {
        node: { kind: "function" as const, name: SqlFunctionName.Greatest, arguments: argumentNodes },
        referencedAliases: Expression.mergeAliases(
            ...alternatives.map((alternative) => alternative instanceof Expression ? alternative.referencedAliases : [])
        ),
        family: source?.family ?? ColumnFamily.Opaque,
        decode: source?.decode ?? DeclaredDecode.None,
        isNeverNull: false,
        defaultKey: null,
    };

    return LensCast.narrow(source === null ? new Expression(parts) : FamilyExpressionFactory.deriveFrom(source, parts));
}
