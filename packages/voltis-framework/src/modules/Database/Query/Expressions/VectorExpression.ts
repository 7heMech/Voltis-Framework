import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { NumericExpression } from "#voltis/modules/Database/Query/Expressions/NumericExpression";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { SqlFunctionName } from "#voltis/modules/Database/Query/Ast/SqlFunctionName";
import { VectorDistanceOperator } from "#voltis/modules/Database/Query/Ast/VectorDistanceOperator";
import type { BindNode, ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { Comparand } from "#voltis/modules/Database/Query/Expressions/Types/Comparand";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";
import type { ExpressionParts } from "#voltis/modules/Database/Query/Expressions/Types/ExpressionParts";
import type { VectorOperators } from "#voltis/modules/Database/Query/Expressions/Types/VectorOperators";

/**
 * The pgvector family. A bound vector travels as pgvector's text form
 * (`'[1,2,3]'`) with `::vector` — a JavaScript array would arrive as a
 * Postgres array literal, which pgvector rejects — and its dimension
 * count is checked against the declaration before the wire (the one
 * declaration check the builder can afford).
 */
export class VectorExpression<Type, Refs extends string, NeverNull extends boolean = false>
    extends Expression<Type, Refs, NeverNull>
    implements VectorOperators<Refs>
{
    public declare readonly $family: "vector";

    public constructor(
        parts: ExpressionParts,
        public readonly declaredDimensions: number | null
    )
    {
        super(parts);
    }

    public l2Distance<OtherRefs extends string = never>(other: Comparand<readonly number[], OtherRefs>): NumericExpression<number, Refs | OtherRefs>
    {
        return this.distance(VectorDistanceOperator.L2, other);
    }

    public cosineDistance<OtherRefs extends string = never>(other: Comparand<readonly number[], OtherRefs>): NumericExpression<number, Refs | OtherRefs>
    {
        return this.distance(VectorDistanceOperator.Cosine, other);
    }

    public innerProductDistance<OtherRefs extends string = never>(other: Comparand<readonly number[], OtherRefs>): NumericExpression<number, Refs | OtherRefs>
    {
        return this.distance(VectorDistanceOperator.InnerProduct, other);
    }

    public l1Distance<OtherRefs extends string = never>(other: Comparand<readonly number[], OtherRefs>): NumericExpression<number, Refs | OtherRefs>
    {
        return this.distance(VectorDistanceOperator.L1, other);
    }

    public dimensions(): NumericExpression<number, Refs>
    {
        return new NumericExpression(this.partsWith({
            node: { kind: "function", name: SqlFunctionName.VectorDims, arguments: [this.node] },
            family: ColumnFamily.Numeric,
            decode: DeclaredDecode.None,
            isNeverNull: false,
            defaultKey: null,
        }));
    }

    protected override bindComparand(value: DatabaseValue): ExpressionNode
    {
        if (Array.isArray(value) === false)
        {
            throw new QueryBuildError("a vector comparand must be an array of numbers");
        }

        const components = value as readonly unknown[];

        if (components.some((component) => typeof component !== "number" || Number.isFinite(component) === false))
        {
            throw new QueryBuildError("a vector comparand must hold finite numbers only");
        }

        if (this.declaredDimensions !== null && components.length !== this.declaredDimensions)
        {
            throw new QueryBuildError(
                `a vector comparand must have ${this.declaredDimensions} dimensions to match the column — received ${components.length}`
            );
        }

        return {
            kind: "bind",
            value: `[${components.map((component) => String(component)).join(",")}]`,
            castTo: { kind: "sql_type", typeName: "vector", schemaName: null, isUserDefined: false, isArray: false },
        };
    }

    protected override bindComparandList(): BindNode
    {
        throw new QueryBuildError("in() and notIn() are not defined for vectors — order by a distance instead");
    }

    private distance<OtherRefs extends string>(
        operator: VectorDistanceOperator,
        other: Comparand<readonly number[], OtherRefs>
    ): NumericExpression<number, Refs | OtherRefs>
    {
        return new NumericExpression(this.partsWith({
            node: { kind: "vector_distance", operator, left: this.node, right: this.comparandNode(other) },
            referencedAliases: this.referencesWith(other),
            family: ColumnFamily.Numeric,
            decode: DeclaredDecode.None,
            isNeverNull: false,
            defaultKey: null,
        }));
    }
}
