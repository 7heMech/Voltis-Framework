import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DatePartField } from "#voltis/modules/Database/Query/Ast/DatePartField";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { NumericExpression } from "#voltis/modules/Database/Query/Expressions/NumericExpression";
import { SortDirection } from "#voltis/modules/Database/Query/Ast/SortDirection";
import { TemporalExpression } from "#voltis/modules/Database/Query/Expressions/TemporalExpression";
import { TemporalKind } from "#voltis/modules/Database/Schema/Types/TemporalKind";
import { TemporalPartNodes } from "#voltis/modules/Database/Query/Expressions/Internal/TemporalPartNodes";
import type { AtTimeZoneNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { DatePartOperators, DateTimeProjectionOperators, TimePartOperators } from "#voltis/modules/Database/Query/Expressions/Types/TemporalOperators";
import type { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import type { LocalDateTime } from "#voltis/modules/DateTime/LocalDateTime";
import type { LocalTime } from "#voltis/modules/DateTime/LocalTime";
import type { OrderItemNode } from "#voltis/modules/Database/Query/Ast/ProjectionNode";

/**
 * `(instant at time zone $n)` — a wall-clock datetime in that zone,
 * whose parts are now meaningful. Extends the expression core rather
 * than `TemporalExpression` because the two construct each other and
 * an ESM `extends` across that cycle would fail at load; the shared
 * part nodes live in `TemporalPartNodes`.
 */
export class ZonedTemporalExpression<Refs extends string>
    extends Expression<LocalDateTime, Refs>
    implements DatePartOperators<Refs>, TimePartOperators<Refs>, DateTimeProjectionOperators<Refs>
{
    public declare readonly $family: "temporal";

    public constructor(node: AtTimeZoneNode, referencedAliases: readonly string[])
    {
        super({
            node,
            referencedAliases,
            family: ColumnFamily.Temporal,
            decode: DeclaredDecode.None,
            isNeverNull: false,
            defaultKey: null,
        });
    }

    /** A zoned wall-clock datetime orders as a `timestamp`: the kind its keyset boundary casts back to. */
    protected override orderItem(direction: SortDirection): OrderItemNode
    {
        return { ...super.orderItem(direction), temporalKind: TemporalKind.LocalDateTime };
    }

    public date(): TemporalExpression<LocalDate, Refs>
    {
        return new TemporalExpression(this.partsWith({ node: TemporalPartNodes.projectTo(this.node, "date") }), TemporalKind.LocalDate);
    }

    public time(): TemporalExpression<LocalTime, Refs>
    {
        return new TemporalExpression(this.partsWith({ node: TemporalPartNodes.projectTo(this.node, "time") }), TemporalKind.LocalTime);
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
        return new NumericExpression(this.partsWith({
            node: TemporalPartNodes.extract(this.node, field),
            family: ColumnFamily.Numeric,
        }));
    }
}
