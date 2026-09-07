import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { EnumColumnDefinition } from "@voltis/modules/Database/Schema/Columns/EnumColumnDefinition";
import { EnumExpression } from "@voltis/modules/Database/Query/Expressions/EnumExpression";
import { FamilyExpressionFactory } from "@voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import { LensCast } from "@voltis/modules/Database/Query/Expressions/Internal/LensCast";
import { TemporalColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import { TemporalExpression } from "@voltis/modules/Database/Query/Expressions/TemporalExpression";
import { VectorColumnDefinition } from "@voltis/modules/Database/Schema/Columns/VectorColumnDefinition";
import { VectorExpression } from "@voltis/modules/Database/Query/Expressions/VectorExpression";
import type { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { ExpressionParts } from "@voltis/modules/Database/Query/Expressions/Types/ExpressionParts";
import type { OperatorsForFamily } from "@voltis/modules/Database/Query/Expressions/Types/OperatorsForFamily";
import type { SqlTypeNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";

/**
 * `cast(expression, columnBuilder)` — the target is a column
 * declaration, so the cast vocabulary and the result's family surface
 * are the schema DSL's own, enum type names included.
 */
export function cast<Target extends ColumnDefinition<ColumnState, ColumnFamily, string>, Refs extends string>(
    expression: Expression<unknown, Refs, boolean>,
    target: Target
): OperatorsForFamily<Target["$family"], Target["$state"]["type"], Refs>
{
    const targetType: SqlTypeNode = target instanceof EnumColumnDefinition
        ? { kind: "sql_type", typeName: target.enumType.typeName, schemaName: target.enumType.schemaName, isUserDefined: true, isArray: false }
        : { kind: "sql_type", typeName: target.sqlType, schemaName: null, isUserDefined: false, isArray: false };
    const parts: ExpressionParts = {
        node: { kind: "cast", expression: expression.node, targetType },
        referencedAliases: expression.referencedAliases,
        family: target.family,
        decode: target.family === ColumnFamily.Vector ? DeclaredDecode.Vector : target.declaredDecode,
        isNeverNull: false,
        defaultKey: null,
    };

    if (target instanceof EnumColumnDefinition)
    {
        return LensCast.narrow(new EnumExpression(parts, target.enumType));
    }

    if (target instanceof TemporalColumnDefinition)
    {
        return LensCast.narrow(new TemporalExpression(parts, target.temporalKind));
    }

    if (target instanceof VectorColumnDefinition)
    {
        return LensCast.narrow(new VectorExpression(parts, target.dimensions));
    }

    return LensCast.narrow(FamilyExpressionFactory.create(target.family, parts));
}
