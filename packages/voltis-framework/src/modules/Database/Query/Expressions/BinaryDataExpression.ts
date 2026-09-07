import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";

/** The `bytea` family: equality and null tests only. */
export class BinaryDataExpression<Type, Refs extends string, NeverNull extends boolean = false>
    extends Expression<Type, Refs, NeverNull>
{
    public declare readonly $family: "binary";
}
