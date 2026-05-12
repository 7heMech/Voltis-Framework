import type { RuleResult, ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import type { FieldReference } from "@voltis/modules/Validation/Refs/FieldReference";
import { describeComparand, resolveRefOrValue } from "@voltis/modules/Validation/Helpers/resolveRefOrValue";

/**
 * Universal equality / non-equality rules used by `FieldValidator.equalTo`
 * and `notEqualTo`. They accept either a literal or a `FieldReference`.
 *
 * Comparison semantics:
 *  - Two `Date` instances compare by `getTime()` (value equality).
 *  - Anything else compares with `===` (reference / primitive equality).
 *
 * That covers the common cases (string, number, boolean, Date) without
 * forcing a deep-equality dependency. Userland that needs deep object
 * comparison can use `.custom(...)` until a dedicated `.deepEquals(...)`
 * lands later.
 */
export class EqualToRule<Input> implements ValidationRule<Input>
{
    public readonly name: string = "equalTo";
    private readonly comparand: Input | FieldReference<Input>;

    public constructor(comparand: Input | FieldReference<Input>)
    {
        this.comparand = comparand;
    }

    public placeholders(): Record<string, unknown>
    {
        return { reference: describeComparand(this.comparand) };
    }

    public validate(value: Input, context: ValidationContext): RuleResult
    {
        const resolved = resolveRefOrValue<Input>(this.comparand, context);

        if (resolved === undefined || resolved === null)
        {
            return "Cannot compare to :reference because it is not provided.";
        }

        if (areEqual(value, resolved))
        {
            return true;
        }

        return "Must equal :reference.";
    }
}

export class NotEqualToRule<Input> implements ValidationRule<Input>
{
    public readonly name: string = "notEqualTo";
    private readonly comparand: Input | FieldReference<Input>;

    public constructor(comparand: Input | FieldReference<Input>)
    {
        this.comparand = comparand;
    }

    public placeholders(): Record<string, unknown>
    {
        return { reference: describeComparand(this.comparand) };
    }

    public validate(value: Input, context: ValidationContext): RuleResult
    {
        const resolved = resolveRefOrValue<Input>(this.comparand, context);

        if (resolved === undefined || resolved === null)
        {
            // Intentional asymmetry with `EqualToRule`: an absent
            // reference means there is no value to collide with,
            // so the inequality constraint is vacuously satisfied
            // — pass. `EqualToRule` fails in the same situation
            // because "equal to a missing reference" is never
            // satisfiable. The two rules answer different
            // questions; the asymmetry is the right behaviour, not
            // a bug to "fix" symmetrically. The regression test in
            // `ComparisonRules.test.ts` pins this contract.
            return true;
        }

        if (!areEqual(value, resolved))
        {
            return true;
        }

        return "Must not equal :reference.";
    }
}

function areEqual(left: unknown, right: unknown): boolean
{
    if (left instanceof Date && right instanceof Date)
    {
        return left.getTime() === right.getTime();
    }

    return left === right;
}
