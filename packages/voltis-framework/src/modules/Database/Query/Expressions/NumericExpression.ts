import { BinaryOperator } from "@voltis/modules/Database/Query/Ast/BinaryOperator";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { BooleanExpression, Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SqlFunctionName } from "@voltis/modules/Database/Query/Ast/SqlFunctionName";
import { UnaryOperator } from "@voltis/modules/Database/Query/Ast/UnaryOperator";
import type { Comparand } from "@voltis/modules/Database/Query/Expressions/Types/Comparand";
import type { NumericOperators } from "@voltis/modules/Database/Query/Expressions/Types/NumericOperators";
import type { OrderedOperators } from "@voltis/modules/Database/Query/Expressions/Types/OrderedOperators";

/** `.asNumber()` turns a string-typed numeric result into `number`, keeping `| null`. */
type NumberDecoded<Type> = Type extends string ? number : Type;

/** `.asBigInt()` turns a string-typed numeric result into `bigint`, keeping `| null`. */
type BigIntDecoded<Type> = Type extends string ? bigint : Type;

/**
 * The numeric family: ordering comparisons and arithmetic, every
 * result numeric again so operators chain. `asNumber()` / `asBigInt()`
 * DECLARE a decode for the int8 / numeric strings the driver hands
 * back (`sum` over an integer column, a `bigint()` column) — the row
 * decoder applies it under the safe-integer guard.
 */
export class NumericExpression<Type, Refs extends string, NeverNull extends boolean = false, Key extends string | null = string | null>
    extends Expression<Type, Refs, NeverNull, Key>
    implements OrderedOperators<Refs, Type>, NumericOperators<Refs, Type>
{
    public declare readonly $family: "numeric";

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

    public plus<OtherRefs extends string = never>(amount: Comparand<NonNullable<Type>, OtherRefs>): NumericExpression<Type, Refs | OtherRefs>
    {
        return this.arithmetic(BinaryOperator.Plus, amount);
    }

    public minus<OtherRefs extends string = never>(amount: Comparand<NonNullable<Type>, OtherRefs>): NumericExpression<Type, Refs | OtherRefs>
    {
        return this.arithmetic(BinaryOperator.Minus, amount);
    }

    public times<OtherRefs extends string = never>(factor: Comparand<NonNullable<Type>, OtherRefs>): NumericExpression<Type, Refs | OtherRefs>
    {
        return this.arithmetic(BinaryOperator.Times, factor);
    }

    public dividedBy<OtherRefs extends string = never>(divisor: Comparand<NonNullable<Type>, OtherRefs>): NumericExpression<Type, Refs | OtherRefs>
    {
        return this.arithmetic(BinaryOperator.DividedBy, divisor);
    }

    public modulo<OtherRefs extends string = never>(divisor: Comparand<NonNullable<Type>, OtherRefs>): NumericExpression<Type, Refs | OtherRefs>
    {
        return this.arithmetic(BinaryOperator.Modulo, divisor);
    }

    public abs(): NumericExpression<Type, Refs>
    {
        return new NumericExpression(this.partsWith({
            node: { kind: "function", name: SqlFunctionName.Abs, arguments: [this.node] },
            isNeverNull: false,
            defaultKey: null,
        }));
    }

    public round(decimalPlaces: number = 0): NumericExpression<Type, Refs>
    {
        if (Number.isSafeInteger(decimalPlaces) === false || decimalPlaces < 0)
        {
            throw new QueryBuildError(`round() takes a non-negative integer number of decimal places — received ${String(decimalPlaces)}`);
        }

        return new NumericExpression(this.partsWith({
            node: {
                kind: "function",
                name: SqlFunctionName.Round,
                arguments: [this.node, { kind: "bind", value: decimalPlaces, castTo: null }],
            },
            isNeverNull: false,
            defaultKey: null,
        }));
    }

    public negate(): NumericExpression<Type, Refs>
    {
        return new NumericExpression(this.partsWith({
            node: { kind: "unary", operator: UnaryOperator.Negate, operand: this.node },
            isNeverNull: false,
            defaultKey: null,
        }));
    }

    /** Declares the guarded number decode for a string-typed numeric result. */
    public asNumber(): NumericExpression<NumberDecoded<Type>, Refs, NeverNull, Key>
    {
        return new NumericExpression(this.partsWith({ decode: DeclaredDecode.Number }));
    }

    /** Declares the exact bigint decode for a string-typed numeric result. */
    public asBigInt(): NumericExpression<BigIntDecoded<Type>, Refs, NeverNull, Key>
    {
        return new NumericExpression(this.partsWith({ decode: DeclaredDecode.BigInt }));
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

    private arithmetic<OtherRefs extends string>(
        operator: BinaryOperator,
        value: Comparand<NonNullable<Type>, OtherRefs>
    ): NumericExpression<Type, Refs | OtherRefs>
    {
        return new NumericExpression(this.partsWith({
            node: { kind: "binary", operator, left: this.node, right: this.comparandNode(value) },
            referencedAliases: this.referencesWith(value),
            isNeverNull: false,
            defaultKey: null,
        }));
    }
}
