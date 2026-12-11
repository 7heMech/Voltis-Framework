import type { ArrayExpression } from "#voltis/modules/Database/Query/Expressions/ArrayExpression";
import type { BinaryDataExpression } from "#voltis/modules/Database/Query/Expressions/BinaryDataExpression";
import type { BooleanExpression, Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import type { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import type { EnumExpression } from "#voltis/modules/Database/Query/Expressions/EnumExpression";
import type { JsonExpression } from "#voltis/modules/Database/Query/Expressions/JsonExpression";
import type { NumericExpression } from "#voltis/modules/Database/Query/Expressions/NumericExpression";
import type { TemporalExpression } from "#voltis/modules/Database/Query/Expressions/TemporalExpression";
import type { TextExpression } from "#voltis/modules/Database/Query/Expressions/TextExpression";
import type { TsVectorExpression } from "#voltis/modules/Database/Query/Expressions/TsVectorExpression";
import type { VectorExpression } from "#voltis/modules/Database/Query/Expressions/VectorExpression";

/**
 * The lens for a DERIVED value — `coalesce`, `nullif`, `greatest`,
 * `least`, `cast`, a closed `case` — by the FAMILY it carries: the
 * family of the expression it derives from (or the cast's target),
 * never inferred from the TypeScript type. The runtime picks the
 * class from the same family, so the surface the lens shows is
 * exactly the surface the object has — a derived enum keeps its enum
 * casts, a derived text value its patterns, and a value whose family
 * is unknown (a union, or nothing but bound values) keeps equality
 * alone. An encrypted family derives to `never`: nothing computes
 * over ciphertext, and the runtime refuses the call.
 */
export type OperatorsForFamily<Family extends ColumnFamily, Type, Refs extends string, NeverNull extends boolean = false> =
    Family extends "encrypted" ? never
        : Family extends "numeric" ? NumericExpression<Type, Refs, NeverNull>
        : Family extends "text" ? TextExpression<Type, Refs, NeverNull>
            : Family extends "boolean" ? BooleanExpression<Refs, NeverNull, Extract<Type, boolean | null>>
                : Family extends "temporal" ? TemporalExpression<Type, Refs, NeverNull>
                    : Family extends "enum" ? EnumExpression<Type, Refs, NeverNull>
                        : Family extends "jsonb" ? JsonExpression<Type, Refs, NeverNull>
                            : Family extends "array" ? ArrayExpression<Type, Refs, NeverNull>
                                : Family extends "vector" ? VectorExpression<Type, Refs, NeverNull>
                                    : Family extends "fulltext" ? TsVectorExpression<Type, Refs, NeverNull>
                                        : Family extends "binary" ? BinaryDataExpression<Type, Refs, NeverNull>
                                            : Expression<Type, Refs, NeverNull>;
