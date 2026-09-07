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

/** `greatest(a, b, …)` — the largest, NULL only when every argument is; carries the family surface of its first expression argument. */
export function greatest<Type, Refs extends string>(
    ...candidates: readonly (Type | Expression<Type | null, Refs, boolean>)[]
): OperatorsForType<Type, Refs>
{
    if (candidates.length === 0)
    {
        throw new QueryBuildError("greatest() needs at least one argument");
    }

    const source = candidates.find((candidate): candidate is Expression<Type | null, Refs, boolean> => candidate instanceof Expression) ?? null;
    const argumentNodes: ExpressionNode[] = candidates.map((candidate) =>
        candidate instanceof Expression ? candidate.node : BindNodes.plain(candidate)
    );
    
    const parts = {
        node: { kind: "function" as const, name: SqlFunctionName.Greatest, arguments: argumentNodes },
        referencedAliases: Expression.mergeAliases(
            ...candidates.map((candidate) => candidate instanceof Expression ? candidate.referencedAliases : [])
        ),
        family: source?.family ?? ColumnFamily.Opaque,
        decode: source?.decode ?? DeclaredDecode.None,
        isNeverNull: false,
        defaultKey: null,
    };

    return LensCast.narrow(source === null ? new Expression(parts) : FamilyExpressionFactory.deriveFrom(source, parts));
}
