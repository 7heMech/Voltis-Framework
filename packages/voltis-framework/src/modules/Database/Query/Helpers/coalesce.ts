import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { BindNodes } from "#voltis/modules/Database/Query/Expressions/Internal/BindNodes";
import { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { FamilyExpressionFactory } from "#voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import { LensCast } from "#voltis/modules/Database/Query/Expressions/Internal/LensCast";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { SqlFunctionName } from "#voltis/modules/Database/Query/Ast/SqlFunctionName";
import type { AlternativeFamily, AlternativeRefs, AlternativesNeverNull, AlternativeType } from "#voltis/modules/Database/Query/Expressions/Types/Alternatives";
import type { AnyExpression } from "#voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import type { ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { OperatorsForFamily } from "#voltis/modules/Database/Query/Expressions/Types/OperatorsForFamily";

/** `coalesce(a, b, …)` — the first non-null; never-null when any argument is, with the family surface of its first expression argument. */
export function coalesce<Alternatives extends readonly unknown[]>(
    ...alternatives: Alternatives
): OperatorsForFamily<AlternativeFamily<Alternatives>, AlternativeType<Alternatives[number]>, AlternativeRefs<Alternatives[number]>, AlternativesNeverNull<Alternatives>>
{
    if (alternatives.length === 0)
    {
        throw new QueryBuildError("coalesce() needs at least one argument");
    }

    FamilyExpressionFactory.requireUnencrypted("coalesce()", alternatives);

    const source = alternatives.find((alternative): alternative is AnyExpression => alternative instanceof Expression) ?? null;
    const argumentNodes: ExpressionNode[] = alternatives.map((alternative, index) =>
        alternative instanceof Expression
            ? alternative.node
            : BindNodes.plain(alternative, `coalesce() argument ${index + 1}`)
    );
    
    const parts = {
        node: { kind: "function" as const, name: SqlFunctionName.Coalesce, arguments: argumentNodes },
        referencedAliases: Expression.mergeAliases(
            ...alternatives.map((alternative) => alternative instanceof Expression ? alternative.referencedAliases : [])
        ),
        family: source?.family ?? ColumnFamily.Opaque,
        decode: source?.decode ?? DeclaredDecode.None,
        // NULL only when every argument is: one never-null expression or
        // non-null value settles it — the same answer the type derives.
        isNeverNull: alternatives.some((alternative) =>
            alternative instanceof Expression ? alternative.isNeverNull : alternative !== null
        ),
        defaultKey: null,
    };

    return LensCast.narrow(source === null ? new Expression(parts) : FamilyExpressionFactory.deriveFrom(source, parts));
}
