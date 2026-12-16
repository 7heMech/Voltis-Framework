import { BinaryOperator } from "#voltis/modules/Database/Query/Ast/BinaryOperator";
import { BooleanExpression, Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DatePartField } from "#voltis/modules/Database/Query/Ast/DatePartField";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { NumericExpression } from "#voltis/modules/Database/Query/Expressions/NumericExpression";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { SortDirection } from "#voltis/modules/Database/Query/Ast/SortDirection";
import { SqlTypeNodeFactory } from "#voltis/modules/Database/Query/Expressions/Internal/SqlTypeNodeFactory";
import { TemporalKind } from "#voltis/modules/Database/Schema/Types/TemporalKind";
import { TemporalPartNodes } from "#voltis/modules/Database/Query/Expressions/Internal/TemporalPartNodes";
import { ZonedTemporalExpression } from "#voltis/modules/Database/Query/Expressions/ZonedTemporalExpression";
import type { Comparand } from "#voltis/modules/Database/Query/Expressions/Types/Comparand";
import type { Duration } from "#voltis/modules/DateTime/Duration";
import type { ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { ExpressionParts } from "#voltis/modules/Database/Query/Expressions/Types/ExpressionParts";
import type { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import type { LocalTime } from "#voltis/modules/DateTime/LocalTime";
import type { OrderItemNode } from "#voltis/modules/Database/Query/Ast/ProjectionNode";
import type { OrderedOperators } from "#voltis/modules/Database/Query/Expressions/Types/OrderedOperators";

/**
 * The temporal family. The runtime class carries every part and
 * `atZone()`; the lens exposes them by kind, and the
 * runtime enforces the same rule fail-closed: an `Instant` has no date
 * parts until `atZone()` fixes the day boundary. `plus` / `minus` bind
 * a `Duration` as an ISO 8601 interval literal. `temporalKind` is
 * `null` for a derived value whose kind the runtime cannot know — the
 * lens still governs those at compile time.
 */
export class TemporalExpression<Type, Refs extends string, NeverNull extends boolean = false, Key extends string | null = string | null>
    extends Expression<Type, Refs, NeverNull, Key>
    implements OrderedOperators<Refs, Type>
{
    public declare readonly $family: "temporal";

    public constructor(
        parts: ExpressionParts<Key>,
        public readonly temporalKind: TemporalKind | null
    )
    {
        super(parts);
    }

    /** The order item carries the kind, so a keyset boundary over this value is cast back to its own SQL type. */
    protected override orderItem(direction: SortDirection): OrderItemNode
    {
        return { ...super.orderItem(direction), temporalKind: this.temporalKind };
    }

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

    public before<OtherRefs extends string = never>(value: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>
    {
        return this.lt(value);
    }

    public after<OtherRefs extends string = never>(value: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>
    {
        return this.gt(value);
    }

    public plus(duration: Duration): TemporalExpression<Type, Refs>
    {
        return this.shift(BinaryOperator.Plus, duration);
    }

    public minus(duration: Duration): TemporalExpression<Type, Refs>
    {
        return this.shift(BinaryOperator.Minus, duration);
    }

    /** `(x at time zone $n)` — fixes the day boundary of an instant; the zone binds. */
    public atZone(zone: string): ZonedTemporalExpression<Refs>
    {
        if (this.temporalKind !== null && this.temporalKind !== TemporalKind.Instant)
        {
            throw new QueryBuildError("atZone() applies to a timestamptz — a zone-free temporal already has its parts directly");
        }

        if (zone.length === 0 || zone.includes("\0"))
        {
            throw new QueryBuildError("atZone() needs a non-empty IANA time zone name");
        }

        return new ZonedTemporalExpression(
            { kind: "at_time_zone", expression: this.node, zone },
            this.referencedAliases
        );
    }

    public date(): TemporalExpression<LocalDate, Refs>
    {
        this.requirePartsAvailable();

        return new TemporalExpression(
            this.partsWith({ node: TemporalPartNodes.projectTo(this.node, "date"), isNeverNull: false, defaultKey: null }),
            TemporalKind.LocalDate
        );
    }

    public time(): TemporalExpression<LocalTime, Refs>
    {
        this.requirePartsAvailable();

        return new TemporalExpression(
            this.partsWith({ node: TemporalPartNodes.projectTo(this.node, "time"), isNeverNull: false, defaultKey: null }),
            TemporalKind.LocalTime
        );
    }

    public year(): NumericExpression<number, Refs>
    {
        return this.part(DatePartField.Year);
    }

    public month(): NumericExpression<number, Refs>
    {
        return this.part(DatePartField.Month);
    }

    public day(): NumericExpression<number, Refs>
    {
        return this.part(DatePartField.Day);
    }

    public hour(): NumericExpression<number, Refs>
    {
        return this.part(DatePartField.Hour);
    }

    public minute(): NumericExpression<number, Refs>
    {
        return this.part(DatePartField.Minute);
    }

    public second(): NumericExpression<number, Refs>
    {
        return this.part(DatePartField.Second);
    }

    private part(field: DatePartField): NumericExpression<number, Refs>
    {
        this.requirePartsAvailable();

        return new NumericExpression(this.partsWith({
            node: TemporalPartNodes.extract(this.node, field),
            family: ColumnFamily.Numeric,
            decode: DeclaredDecode.None,
            isNeverNull: false,
            defaultKey: null,
        }));
    }

    private requirePartsAvailable(): void
    {
        if (this.temporalKind === TemporalKind.Instant)
        {
            throw new QueryBuildError(
                "date parts on a timestamptz need atZone(zone) first — the day boundary depends on the zone"
            );
        }
    }

    private shift(operator: BinaryOperator, duration: Duration): TemporalExpression<Type, Refs>
    {
        const isDate = this.temporalKind === TemporalKind.LocalDate;

        if (isDate)
        {
            TemporalExpression.requireDateLevelDuration(duration);
        }

        // Postgres reads an interval literal's sign per FIELD (`P-1D`)
        // and rejects the leading form the primitive renders (`-P1D`),
        // so a backwards shift binds the magnitude and flips the
        // operator instead of carrying the sign into the literal.
        const shiftsBackwards = duration.isNegative();

        const shifted: ExpressionNode = {
            kind: "binary",
            operator: shiftsBackwards ? TemporalExpression.opposite(operator) : operator,
            left: this.node,
            right: {
                kind: "bind",
                value: (shiftsBackwards ? duration.abs() : duration).toIso(),
                castTo: SqlTypeNodeFactory.builtIn("interval"),
            },
        };

        return new TemporalExpression(
            this.partsWith({
                // `date + interval` answers a TIMESTAMP, so a date's
                // shift casts back to the type it is declared as —
                // exact, because a date-level shift always lands on
                // midnight and there is no time part to lose.
                node: isDate ? { kind: "cast", expression: shifted, targetType: SqlTypeNodeFactory.builtIn("date") } : shifted,
                isNeverNull: false,
                defaultKey: null,
            }),
            this.temporalKind
        );
    }

    private static opposite(operator: BinaryOperator): BinaryOperator
    {
        return operator === BinaryOperator.Plus ? BinaryOperator.Minus : BinaryOperator.Plus;
    }

    /**
     * A calendar date shifts by date-level units alone — the rule
     * `LocalDate.plus` holds in memory, held here so the two agree:
     * an hour added to a date has no meaning, and the server would
     * answer a timestamp under a type that says date.
     */
    private static requireDateLevelDuration(duration: Duration): void
    {
        if (duration.hours === 0 && duration.minutes === 0 && duration.seconds === 0 && duration.milliseconds === 0)
        {
            return;
        }

        throw new QueryBuildError(
            "a date shifts by date-level units only (years, months, weeks, days) — for time arithmetic cast it first, " +
            "as cast(column, timestamp()).plus(duration)"
        );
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
