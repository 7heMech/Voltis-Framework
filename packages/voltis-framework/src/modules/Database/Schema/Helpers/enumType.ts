import { EnumColumnDefinition } from "#voltis/modules/Database/Schema/Columns/EnumColumnDefinition";
import type { Fresh } from "#voltis/modules/Database/Schema/Types/Fresh";

/**
 * A Postgres enum type as a column declaration, reusable across tables:
 * `const planType = enumType('plan', ['free', 'pro'])`. The cell type
 * is the literal union of the values; every bound value casts to the
 * type; ordering is declaration order. The name may be schema-qualified
 * (`'app.plan'`).
 */
export function enumType<const Values extends readonly string[]>(typeName: string, values: Values): EnumColumnDefinition<Fresh<Values[number]>>
{
    return new EnumColumnDefinition(typeName, values);
}
