import { BinaryOperator } from "#voltis/modules/Database/Query/Ast/BinaryOperator";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { BooleanExpression, Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { SqlFunctionName } from "#voltis/modules/Database/Query/Ast/SqlFunctionName";
import { SqlTypeNodeFactory } from "#voltis/modules/Database/Query/Expressions/Internal/SqlTypeNodeFactory";
import { UnaryOperator } from "#voltis/modules/Database/Query/Ast/UnaryOperator";
import type { Comparand } from "#voltis/modules/Database/Query/Expressions/Types/Comparand";
import type { NumericOperators } from "#voltis/modules/Database/Query/Expressions/Types/NumericOperators";
import type { OrderedOperators } from "#voltis/modules/Database/Query/Expressions/Types/OrderedOperators";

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

    /** To the nearest integer — the server answers in the receiver's own type, so the result keeps it. */
    public round(): NumericExpression<Type, Refs>;
    /** To a number of decimal places — `numeric` alone, so the result is a numeric STRING (see the implementation's note). */
    public round(decimalPlaces: number): NumericExpression<string, Refs>;
    public round(decimalPlaces?: number): NumericExpression<Type | string, Refs>
    {
        if (decimalPlaces === undefined)
        {
            return new NumericExpression(this.partsWith({
                node: { kind: "function", name: SqlFunctionName.Round, arguments: [this.node] },
                isNeverNull: false,
                defaultKey: null,
            }));
        }

        if (Number.isSafeInteger(decimalPlaces) === false || decimalPlaces < 0)
        {
            throw new QueryBuildError(`round() takes a non-negative integer number of decimal places — received ${String(decimalPlaces)}`);
        }

        // Postgres rounds to a number of places for `numeric` and
        // nothing else — a float or an integer receiver has no such
        // function at all — so the value casts, and the result is
        // numeric: precision-critical, and therefore a STRING under
        // the pinned type map, exactly as `sum()` over an integer
        // column is. Casting back to a float would answer `number`
        // and quietly bend a numeric column's own value, which is the
        // loss the map exists to prevent.
        return new NumericExpression(this.partsWith({
            node: {
                kind: "function",
                name: SqlFunctionName.Round,
                arguments: [
                    { kind: "cast", expression: this.node, targetType: SqlTypeNodeFactory.builtIn("numeric") },
                    { kind: "bind", value: decimalPlaces, castTo: null },
                ],
            },
            // A receiver's declared decode belongs to its own type, not
            // to the numeric text this answers.
            decode: DeclaredDecode.None,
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
