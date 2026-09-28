import { ColumnValueDomain } from "@voltis/modules/Validation/Internal/ColumnValueDomain";
import { DatabaseRowProbe } from "@voltis/modules/Validation/Internal/DatabaseRowProbe";
import type { DatabaseCheckTarget } from "@voltis/modules/Validation/Types/DatabaseCheckTarget";
import type { RuleResult, ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";

/**
 * The value check ahead of a field's database rules, under the built-in
 * `type` message key: a value one of the checked columns' types cannot
 * hold fails the field here, and that column's rule never queries it.
 * A statement the server rejects for its value would abort a caller's
 * transaction, so the value is judged in JavaScript first.
 *
 * A field carries one value check however many database rules it
 * chains, so a value fails it once: the first rule pushes it, and each
 * later rule replaces it with one that also covers its own column.
 * Covering builds a new check rather than widening this one, because a
 * `.when()` branch starts from a copy of the field's rules and must
 * never widen the original field's check.
 */
export class ColumnValueRule implements ValidationRule<string | number>
{
    public readonly name: string = "type";

    private readonly targets: readonly DatabaseCheckTarget[];

    public constructor(targets: readonly DatabaseCheckTarget[])
    {
        this.targets = targets;
    }

    /** A check covering this one's columns and `target`'s. */
    public covering(target: DatabaseCheckTarget): ColumnValueRule
    {
        return new ColumnValueRule([...this.targets, target]);
    }

    public validate(value: string | number): RuleResult
    {
        const fitsEveryColumn = this.targets.every(
            (target) => ColumnValueDomain.accepts(value, target.sqlType, target.decode)
        );

        return fitsEveryColumn ? true : "The :attribute is invalid.";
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
 * shared by identical checks in the same validation run. A row deleted
 * between the check and the write fails the write only when a foreign
 * key protects the column.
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
