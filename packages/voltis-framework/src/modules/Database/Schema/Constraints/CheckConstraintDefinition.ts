import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";

/**
 * A check constraint declaration — what `check(name, condition)`
 * returns and the `checks` callback of `table()` hands back. The name
 * is always explicit: a check has no column list to derive one from.
 * Recorded only.
 */
export class CheckConstraintDefinition
{
    private constructor(
        public readonly name: string,
        public readonly condition: BooleanExpression<string, boolean, boolean | null>
    )
    {
    }

    public static named(name: string, condition: BooleanExpression<string, boolean, boolean | null>): CheckConstraintDefinition
    {
        if (typeof name !== "string" || name.length === 0 || name.includes("\0"))
        {
            throw new SchemaDefinitionError("check() needs a non-empty constraint name without NUL characters", { tableName: null, columnName: null });
        }

        if ((condition instanceof Expression) === false)
        {
            throw new SchemaDefinitionError("check() takes a boolean expression", { tableName: null, columnName: null });
        }

        return new CheckConstraintDefinition(name, condition);
    }
}
