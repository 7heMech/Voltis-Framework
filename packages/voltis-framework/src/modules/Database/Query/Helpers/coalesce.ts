import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { BindNodes } from "@voltis/modules/Database/Query/Expressions/Internal/BindNodes";
import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { FamilyExpressionFactory } from "@voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import { LensCast } from "@voltis/modules/Database/Query/Expressions/Internal/LensCast";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SqlFunctionName } from "@voltis/modules/Database/Query/Ast/SqlFunctionName";
import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { OperatorsForType } from "@voltis/modules/Database/Query/Expressions/Types/OperatorsForType";

/** `coalesce(a, b, …)` — the first non-null; in the never-null set, with the family surface of its first expression argument. */
export function coalesce<Type, Refs extends string>(
    ...alternatives: readonly (Type | Expression<Type | null, Refs, boolean>)[]
): OperatorsForType<Type, Refs, true>
{
    if (alternatives.length === 0)
    {
        throw new QueryBuildError("coalesce() needs at least one argument");
    }

    const source = alternatives.find((alternative): alternative is Expression<Type | null, Refs, boolean> => alternative instanceof Expression) ?? null;
    const argumentNodes: ExpressionNode[] = alternatives.map((alternative) =>
        alternative instanceof Expression ? alternative.node : BindNodes.plain(alternative)
    );
    
    const parts = {
        node: { kind: "function" as const, name: SqlFunctionName.Coalesce, arguments: argumentNodes },
        referencedAliases: Expression.mergeAliases(
            ...alternatives.map((alternative) => alternative instanceof Expression ? alternative.referencedAliases : [])
        ),
        family: source?.family ?? ColumnFamily.Opaque,
        decode: source?.decode ?? DeclaredDecode.None,
        isNeverNull: true,
        defaultKey: null,
    };

    return LensCast.narrow(source === null ? new Expression(parts) : FamilyExpressionFactory.deriveFrom(source, parts));
}
