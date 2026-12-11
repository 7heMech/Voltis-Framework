import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { EncryptedColumnDefinition } from "#voltis/modules/Database/Schema/Columns/EncryptedColumnDefinition";
import { EnumColumnDefinition } from "#voltis/modules/Database/Schema/Columns/EnumColumnDefinition";
import { EnumExpression } from "#voltis/modules/Database/Query/Expressions/EnumExpression";
import { FamilyExpressionFactory } from "#voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import { JsonColumnDefinition } from "#voltis/modules/Database/Schema/Columns/JsonColumnDefinition";
import { JsonExpression } from "#voltis/modules/Database/Query/Expressions/JsonExpression";
import { LensCast } from "#voltis/modules/Database/Query/Expressions/Internal/LensCast";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { SqlTypeNodeFactory } from "#voltis/modules/Database/Query/Expressions/Internal/SqlTypeNodeFactory";
import { TemporalColumnDefinition } from "#voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import { TemporalExpression } from "#voltis/modules/Database/Query/Expressions/TemporalExpression";
import { TsVectorColumnDefinition } from "#voltis/modules/Database/Schema/Columns/TsVectorColumnDefinition";
import { TsVectorExpression } from "#voltis/modules/Database/Query/Expressions/TsVectorExpression";
import { VectorColumnDefinition } from "#voltis/modules/Database/Schema/Columns/VectorColumnDefinition";
import { VectorExpression } from "#voltis/modules/Database/Query/Expressions/VectorExpression";
import type { ColumnDefinition } from "#voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";
import type { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import type { ExpressionParts } from "#voltis/modules/Database/Query/Expressions/Types/ExpressionParts";
import type { JsonRefusedMembers } from "#voltis/modules/Database/Query/Expressions/Types/JsonOperators";
import type { OperatorsForFamily } from "#voltis/modules/Database/Query/Expressions/Types/OperatorsForFamily";

/**
 * `cast(expression, columnBuilder)` — the target is a column
 * declaration, so the cast vocabulary and the result's family surface
 * are the schema DSL's own, enum type names included.
 */
export function cast<Target extends ColumnDefinition<ColumnState, ColumnFamily, string>, Refs extends string>(
    expression: Expression<unknown, Refs, boolean>,
    target: Target
): OperatorsForFamily<Target["$family"], Target["$state"]["type"], Refs> & (Target extends JsonColumnDefinition<ColumnState, "json"> ? JsonRefusedMembers : unknown)
{
    if (expression.family === ColumnFamily.Encrypted)
    {
        throw new QueryBuildError("cast() cannot cast an encrypted column — the database holds only its ciphertext");
    }

    if (target instanceof EncryptedColumnDefinition)
    {
        throw new QueryBuildError("cast() cannot cast to an encrypted declaration — encryption happens at the execution boundary, never in the database");
    }

    const parts: ExpressionParts = {
        node: { kind: "cast", expression: expression.node, targetType: SqlTypeNodeFactory.forDefinition(target) },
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

    // The declared text search configuration travels with the cast, so
    // a search-text query parses under it exactly as on a declared column.
    if (target instanceof TsVectorColumnDefinition)
    {
        return LensCast.narrow(new TsVectorExpression(parts, target.textSearchConfiguration));
    }

    // A cast to json() narrows exactly as a json column does: the
    // return type intersects `JsonRefusedMembers`, and the runtime
    // refuses the same members by name.
    if (target instanceof JsonColumnDefinition)
    {
        return LensCast.narrow(new JsonExpression(parts, { supportsJsonbOperators: target.sqlType === "jsonb" }));
    }

    return LensCast.narrow(FamilyExpressionFactory.create(target.family, parts));
}
