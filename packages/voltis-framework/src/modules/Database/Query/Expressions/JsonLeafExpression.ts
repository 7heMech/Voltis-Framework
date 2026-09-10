import { BinaryOperator } from "@voltis/modules/Database/Query/Ast/BinaryOperator";
import { BooleanExpression, Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { SqlFunctionName } from "@voltis/modules/Database/Query/Ast/SqlFunctionName";
import type { BindNode, ExpressionNode, SqlTypeNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { Comparand } from "@voltis/modules/Database/Query/Expressions/Types/Comparand";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { OrderedOperators } from "@voltis/modules/Database/Query/Expressions/Types/OrderedOperators";

/**
 * A leaf of a JSON document (`meta -> 'age'`), compared AS jsonb with
 * the comparand cast by what the runtime can see of it: a number →
 * `to_jsonb($n::numeric)`, a string → `to_jsonb($n::text)`, a boolean
 * → `to_jsonb($n::boolean)`, an object or array → `$n::jsonb`. `->>`
 * would compare as text and get `9 > 18` wrong; this gets it right.
 */
export class JsonLeafExpression<Type, Refs extends string>
    extends Expression<Type, Refs>
    implements OrderedOperators<Refs, Type>
{
    /**
     * The LENS family: a leaf compares and orders but is no document, so a column 
     * over it shows equality and ordering alone. The runtime `family` stays jsonb 
     * for the projection.
     */
    public declare readonly $family: "opaque";

    public gt<OtherRefs extends string = never>(value: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>
    {
        return this.compare(BinaryOperator.GreaterThan, value);
    }

    public gte<OtherRefs extends string = never>(value: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>
    {
        return this.compare(BinaryOperator.GreaterThanOrEqual, value);
    }

    public lt<OtherRefs extends string = never>(value: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>
    {
        return this.compare(BinaryOperator.LessThan, value);
    }

    public lte<OtherRefs extends string = never>(value: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>
    {
        return this.compare(BinaryOperator.LessThanOrEqual, value);
    }

    public between<OtherRefs extends string = never>(
        low: Comparand<NonNullable<Type>, OtherRefs>,
        high: Comparand<NonNullable<Type>, OtherRefs>
    ): BooleanExpression<Refs | OtherRefs>
    {
        return this.range(low, high, false);
    }

    public notBetween<OtherRefs extends string = never>(
        low: Comparand<NonNullable<Type>, OtherRefs>,
        high: Comparand<NonNullable<Type>, OtherRefs>
    ): BooleanExpression<Refs | OtherRefs>
    {
        return this.range(low, high, true);
    }

    protected override bindComparand(value: DatabaseValue): ExpressionNode
    {
        if (value === null)
        {
            return { kind: "bind", value: null, castTo: null };
        }

        if (typeof value === "object" && (value instanceof Date) === false && (value instanceof Uint8Array) === false
            && "toIso" in value === false)
        {
            return { kind: "bind", value, castTo: JsonLeafExpression.type("jsonb") };
        }

        const scalarType = typeof value === "number" || typeof value === "bigint"
            ? "numeric"
            : typeof value === "boolean"
                ? "boolean"
                : "text";

        return {
            kind: "function",
            name: SqlFunctionName.ToJsonb,
            arguments: [{ kind: "bind", value, castTo: JsonLeafExpression.type(scalarType) }],
        };
    }

    /** A leaf's list binds as `jsonb[]`, each element JSON-encoded so a string element parses as a JSON string. */
    protected override bindComparandList(values: readonly DatabaseValue[]): BindNode
    {
        return {
            kind: "bind",
            value: values.map((element) => JSON.stringify(element)),
            castTo: { kind: "sql_type", typeName: "jsonb", schemaName: null, isUserDefined: false, isArray: true },
        };
    }

    private static type(typeName: string): SqlTypeNode
    {
        return { kind: "sql_type", typeName, schemaName: null, isUserDefined: false, isArray: false };
    }

    private range<OtherRefs extends string>(
        low: Comparand<NonNullable<Type>, OtherRefs>,
        high: Comparand<NonNullable<Type>, OtherRefs>,
        negated: boolean
    ): BooleanExpression<Refs | OtherRefs>
    {
        return new BooleanExpression(
            { kind: "between", expression: this.node, low: this.comparandNode(low), high: this.comparandNode(high), negated },
            Expression.mergeAliases(this.referencesWith(low), this.referencesWith(high))
        );
    }
}
