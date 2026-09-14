import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { Comparand } from "@voltis/modules/Database/Query/Expressions/Types/Comparand";
import type { Duration } from "@voltis/modules/DateTime/Duration";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import type { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
import type { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import type { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";
import type { TemporalExpression } from "@voltis/modules/Database/Query/Expressions/TemporalExpression";
import type { ZonedTemporalExpression } from "@voltis/modules/Database/Query/Expressions/ZonedTemporalExpression";

/** The date parts a calendar-bearing temporal exposes. */
export interface DatePartOperators<Refs extends string>
{
    year(): NumericExpression<number, Refs>;
    month(): NumericExpression<number, Refs>;
    day(): NumericExpression<number, Refs>;
}

/** The wall-clock parts a time-bearing temporal exposes. */
export interface TimePartOperators<Refs extends string>
{
    hour(): NumericExpression<number, Refs>;
    minute(): NumericExpression<number, Refs>;
    second(): NumericExpression<number, Refs>;
}

/** A datetime's projections onto its date and its time. */
export interface DateTimeProjectionOperators<Refs extends string>
{
    date(): TemporalExpression<LocalDate, Refs>;
    time(): TemporalExpression<LocalTime, Refs>;
}

/**
 * The parts a temporal exposes BY KIND: an `Instant` has
 * none until `atZone()` fixes the day boundary; the zone-free kinds
 * extract directly, each only the parts it carries.
 */
export type TemporalPartsFor<Type, Refs extends string> =
    [NonNullable<Type>] extends [Instant]
        ? { atZone(zone: string): ZonedTemporalExpression<Refs> }
        : [NonNullable<Type>] extends [LocalDateTime]
            ? DatePartOperators<Refs> & TimePartOperators<Refs> & DateTimeProjectionOperators<Refs>
            : [NonNullable<Type>] extends [LocalDate]
                ? DatePartOperators<Refs>
                : [NonNullable<Type>] extends [LocalTime]
                    ? TimePartOperators<Refs>
                    : unknown;

/** The temporal family's operators beyond ordering; `plus` / `minus` bind a `Duration` as an interval. */
export type TemporalOperators<Refs extends string, Type> =
    & {
        before<OtherRefs extends string = never>(value: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
        after<OtherRefs extends string = never>(value: Comparand<NonNullable<Type>, OtherRefs>): BooleanExpression<Refs | OtherRefs>;
        plus(duration: Duration): TemporalExpression<Type, Refs>;
        minus(duration: Duration): TemporalExpression<Type, Refs>;
    }
    & TemporalPartsFor<Type, Refs>;
