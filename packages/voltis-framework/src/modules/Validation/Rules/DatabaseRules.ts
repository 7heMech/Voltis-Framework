import { ColumnValueDomain } from "@voltis/modules/Validation/Internal/ColumnValueDomain";
import { DatabaseRowProbe } from "@voltis/modules/Validation/Internal/DatabaseRowProbe";
import type { DatabaseCheckTarget } from "@voltis/modules/Validation/Types/DatabaseCheckTarget";
import type { RuleResult, ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";

/**
 * The value check `.unique()` and `.exists()` push just ahead of their
 * database rule, under the built-in `type` message key: a value the
 * checked column's type cannot hold fails the field here, and the
 * database rule never queries it. A statement the server rejects for
 * its value would abort a caller's transaction, so the value is judged
 * in JavaScript first.
 */
export class ColumnValueRule implements ValidationRule<string | number>
{
    public readonly name: string = "type";

    private readonly target: DatabaseCheckTarget;

    public constructor(target: DatabaseCheckTarget)
    {
        this.target = target;
    }

    public validate(value: string | number): RuleResult
    {
        if (ColumnValueDomain.accepts(value, this.target.sqlType, this.target.decode) === false)
        {
            return "The :attribute is invalid.";
        }

        return true;
    }
}

/**
 * `.unique(column)` — the value must not already be in the column. A
 * pre-check: two requests can both pass it, and only the table's unique
 * constraint stops the second insert, which then fails with
 * `UniqueViolationError`. The check is one query on the write side,
 * shared by identical checks in the same validation run.
 *
 * TODO(VOLT-537): an array's elements are checked one query each;
 * batch them into one `= any($1)` query per rule.
 */
export class UniqueRule implements ValidationRule<string | number>
{
    public readonly name: string = "unique";

    private readonly target: DatabaseCheckTarget;

    public constructor(target: DatabaseCheckTarget)
    {
        this.target = target;
    }

    public async validate(value: string | number, context: ValidationContext): Promise<RuleResult>
    {
        // Outside the column's domain the value check beside this rule
        // has already failed the field, and no row can hold the value.
        if (ColumnValueDomain.accepts(value, this.target.sqlType, this.target.decode) === false)
        {
            return true;
        }

        const rowExists = await context.validationRun.shareDatabaseCheck(
            ["unique", this.target.column, this.target.ignoreValue, this.target.where, value],
            () => DatabaseRowProbe.hasRow(this.target, value)
        );

        return rowExists ? "The :attribute has already been taken." : true;
    }
}

/**
 * `.exists(column)` — the value must be in the column, such as a
 * foreign key's target. The check is one query on the write side,
 * shared by identical checks in the same validation run; a row deleted
 * between the check and the write still fails the write itself.
 *
 * TODO(VOLT-537): an array's elements are checked one query each;
 * batch them into one `= any($1)` query per rule.
 */
export class ExistsRule implements ValidationRule<string | number>
{
    public readonly name: string = "exists";

    private readonly target: DatabaseCheckTarget;

    public constructor(target: DatabaseCheckTarget)
    {
        this.target = target;
    }

    public async validate(value: string | number, context: ValidationContext): Promise<RuleResult>
    {
        // Outside the column's domain the value check beside this rule
        // has already failed the field; there is nothing to look up.
        if (ColumnValueDomain.accepts(value, this.target.sqlType, this.target.decode) === false)
        {
            return true;
        }

        const rowExists = await context.validationRun.shareDatabaseCheck(
            ["exists", this.target.column, this.target.ignoreValue, this.target.where, value],
            () => DatabaseRowProbe.hasRow(this.target, value)
        );

        return rowExists ? true : "The selected :attribute is invalid.";
    }
}
