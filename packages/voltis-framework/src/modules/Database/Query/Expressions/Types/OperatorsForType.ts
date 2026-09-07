import type { BooleanExpression, Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import type { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
import type { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import type { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";
import type { TemporalExpression } from "@voltis/modules/Database/Query/Expressions/TemporalExpression";
import type { TextExpression } from "@voltis/modules/Database/Query/Expressions/TextExpression";

/**
 * The lens for a DERIVED value — `coalesce`, `nullif`, `greatest`,
 * `least`, `cast`, a subquery's columns — whose family the type system
 * can only read off the TypeScript type: `number` → numeric, `string` →
 * text, `boolean` → boolean, a datetime primitive → temporal, anything
 * else → equality only. The runtime picks the class from the family it
 * actually knows.
 */
export type OperatorsForType<Type, Refs extends string, NeverNull extends boolean = false> =
    [NonNullable<Type>] extends [number]
        ? NumericExpression<Type, Refs, NeverNull>
        : [NonNullable<Type>] extends [string]
            ? TextExpression<Type, Refs, NeverNull>
            : [NonNullable<Type>] extends [boolean]
                ? BooleanExpression<Refs, NeverNull, Extract<Type, boolean | null>>
                : [NonNullable<Type>] extends [Instant | LocalDateTime | LocalDate | LocalTime]
                    ? TemporalExpression<Type, Refs, NeverNull>
                    : Expression<Type, Refs, NeverNull>;
