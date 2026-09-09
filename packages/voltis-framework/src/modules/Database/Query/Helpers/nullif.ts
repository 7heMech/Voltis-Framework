import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { FamilyExpressionFactory } from "@voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import { LensCast } from "@voltis/modules/Database/Query/Expressions/Internal/LensCast";
import { SqlFunctionName } from "@voltis/modules/Database/Query/Ast/SqlFunctionName";
import type { Comparand } from "@voltis/modules/Database/Query/Expressions/Types/Comparand";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { OperatorsForFamily } from "@voltis/modules/Database/Query/Expressions/Types/OperatorsForFamily";

/** `nullif(expression, value)` — NULL when the two are equal; the expression's own family surface, nullable. */
export function nullif<Source extends Expression<unknown, string, boolean>, OtherRefs extends string = never>(
    expression: Source,
    value: Comparand<Source["$type"], OtherRefs>
): OperatorsForFamily<Source["$family"], Source["$type"] | null, Source["$refs"] | OtherRefs>
{
    FamilyExpressionFactory.requireUnencrypted("nullif()", [expression, value]);

    const valueNode = value instanceof Expression
        ? value.node
        : { kind: "bind" as const, value: value as DatabaseValue, castTo: null };

    return LensCast.narrow(FamilyExpressionFactory.deriveFrom(expression, {
        node: { kind: "function", name: SqlFunctionName.Nullif, arguments: [expression.node, valueNode] },
        referencedAliases: Expression.mergeAliases(
            expression.referencedAliases,
            value instanceof Expression ? value.referencedAliases : []
        ),
        family: expression.family,
        decode: expression.decode,
        isNeverNull: false,
        defaultKey: null,
    }));
}
