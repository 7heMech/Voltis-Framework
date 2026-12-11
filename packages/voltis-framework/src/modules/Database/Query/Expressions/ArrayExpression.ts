import { BinaryOperator } from "#voltis/modules/Database/Query/Ast/BinaryOperator";
import { BindNodes } from "#voltis/modules/Database/Query/Expressions/Internal/BindNodes";
import { BooleanExpression, Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { NumericExpression } from "#voltis/modules/Database/Query/Expressions/NumericExpression";
import { SqlFunctionName } from "#voltis/modules/Database/Query/Ast/SqlFunctionName";
import type { ArrayOperators } from "#voltis/modules/Database/Query/Expressions/Types/ArrayOperators";
import type { ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";

/** The element type of an array cell. */
type ElementOf<Type> = NonNullable<Type> extends readonly (infer Element)[] ? Element : never;

/**
 * The array family (one dimension). Whole-array arguments bind as one
 * Postgres array; `includes(x)` is `@> array[$n]`, so one operator
 * serves both shapes.
 */
export class ArrayExpression<Type, Refs extends string, NeverNull extends boolean = false>
    extends Expression<Type, Refs, NeverNull>
    implements ArrayOperators<Refs, ElementOf<Type>>
{
    public declare readonly $family: "array";

    public contains(other: readonly ElementOf<Type>[]): BooleanExpression<Refs>
    {
        return this.test(BinaryOperator.Contains, other);
    }

    public containedBy(other: readonly ElementOf<Type>[]): BooleanExpression<Refs>
    {
        return this.test(BinaryOperator.ContainedBy, other);
    }

    public overlaps(other: readonly ElementOf<Type>[]): BooleanExpression<Refs>
    {
        return this.test(BinaryOperator.ArrayOverlaps, other);
    }

    public includes(element: ElementOf<Type>): BooleanExpression<Refs>
    {
        return this.contains([element]);
    }

    public length(): NumericExpression<number | null, Refs>
    {
        return new NumericExpression(this.partsWith({
            node: {
                kind: "function",
                name: SqlFunctionName.ArrayLength,
                arguments: [this.node, { kind: "bind", value: 1, castTo: null }],
            },
            family: ColumnFamily.Numeric,
            decode: DeclaredDecode.None,
            isNeverNull: false,
            defaultKey: null,
        }));
    }

    public append(element: ElementOf<Type>): ArrayExpression<readonly ElementOf<Type>[], Refs>
    {
        return this.rewrite(SqlFunctionName.ArrayAppend, element, "append()");
    }

    public prepend(element: ElementOf<Type>): ArrayExpression<readonly ElementOf<Type>[], Refs>
    {
        return this.rewrite(SqlFunctionName.ArrayPrepend, element, "prepend()");
    }

    public remove(element: ElementOf<Type>): ArrayExpression<readonly ElementOf<Type>[], Refs>
    {
        return this.rewrite(SqlFunctionName.ArrayRemove, element, "remove()");
    }

    private test(operator: BinaryOperator, other: readonly ElementOf<Type>[]): BooleanExpression<Refs>
    {
        return new BooleanExpression(
            { kind: "binary", operator, left: this.node, right: this.comparandNode(other) },
            this.referencedAliases
        );
    }

    private rewrite(name: SqlFunctionName, element: ElementOf<Type>, verb: string): ArrayExpression<readonly ElementOf<Type>[], Refs>
    {
        const elementNode: ExpressionNode = BindNodes.plain(element, `the element given to ${verb}`);

        return new ArrayExpression(this.partsWith({
            node: name === SqlFunctionName.ArrayPrepend
                ? { kind: "function", name, arguments: [elementNode, this.node] }
                : { kind: "function", name, arguments: [this.node, elementNode] },
            isNeverNull: false,
            defaultKey: null,
        }));
    }
}
