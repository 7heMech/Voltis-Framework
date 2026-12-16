import { Duration, Instant, LocalDate, LocalDateTime, LocalTime, ZonedDateTime } from "voltis/datetime";

import type { RuleResult, ValidationRule } from "#voltis/modules/Validation/Contracts/ValidationRule";
import type { ValidationContext } from "#voltis/modules/Validation/Contracts/ValidationContext";
import type { FieldReference } from "#voltis/modules/Validation/Refs/FieldReference";
import { describeComparand, resolveRefOrValue } from "#voltis/modules/Validation/Helpers/resolveRefOrValue";

/**
 * Universal equality / non-equality rules used by `FieldValidator.equalTo`
 * and `notEqualTo`. They accept either a literal or a `FieldReference`.
 *
 * Comparison semantics:
 *  - Two `Date` instances compare by `getTime()` (value equality).
 *  - Anything else compares with `===` (reference / primitive equality).
 *
 * That covers the common cases (string, number, boolean, Date) without
 * paying for a deep-equality walk on every check. For structural
 * comparison of objects, arrays, `Map`, `Set`, `RegExp` and typed
 * arrays, use the sibling `DeepEqualToRule` / `NotDeepEqualToRule`
 * surfaced as `.deepEquals(...)` / `.notDeepEquals(...)` on every
 * field.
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

    // Voltis datetime value types are immutable and expose `.equals(other)`
    // for value-based comparison. Two distinct `Instant` instances with the
    // same epoch millis must compare equal under `.equalTo(...)` — the same
    // contract `Date` already enjoys above.
    if (left instanceof Instant && right instanceof Instant)
    {
        return left.equals(right);
    }

    if (left instanceof LocalDate && right instanceof LocalDate)
    {
        return left.equals(right);
    }

    if (left instanceof LocalTime && right instanceof LocalTime)
    {
        return left.equals(right);
    }

    if (left instanceof LocalDateTime && right instanceof LocalDateTime)
    {
        return left.equals(right);
    }

    if (left instanceof ZonedDateTime && right instanceof ZonedDateTime)
    {
        return left.equals(right);
    }

    if (left instanceof Duration && right instanceof Duration)
    {
        return left.equals(right);
    }

    return left === right;
}

/**
 * Options accepted by `.deepEquals(...)` / `.notDeepEquals(...)`.
 *
 * - `strict: false` (default) — non-strict structural equality.
 *   `{ a: 1 }` and `{ a: 1, b: undefined }` are considered equal, and a
 *   class instance with the same own properties as a plain object
 *   literal is considered equal to it. This is the right default for
 *   "did the user actually change anything?" workflows where payloads
 *   round-trip through JSON and lose `undefined` keys.
 * - `strict: true` — strict structural equality. `undefined` keys
 *   count, sparse vs. dense arrays differ, and class instances are
 *   unequal to plain object literals with the same shape. Opt in when
 *   those distinctions matter for the validation contract.
 */
export type DeepEqualOptions = { readonly strict?: boolean };

/**
 * Structural deep-equality rule. Accepts either a literal value or a
 * `FieldReference` (from `v.ref(...)`).
 *
 * The comparison handles `Date`, `Map`, `Set`, `RegExp`, typed arrays,
 * cycles, and arbitrary nested shapes natively, and treats `NaN` as
 * equal to itself.
 *
 * The `strict` option (default `false`) toggles between non-strict and
 * strict structural equality — see `DeepEqualOptions` for the precise
 * difference.
 *
 * Userland chain methods: `.deepEquals(value | ref, { strict? })`.
 */
export class DeepEqualToRule<Input> implements ValidationRule<Input>
{
    public readonly name: string = "deepEquals";
    private readonly comparand: Input | FieldReference<Input>;
    private readonly strictMode: boolean;

    public constructor(comparand: Input | FieldReference<Input>, options: DeepEqualOptions = {})
    {
        this.comparand = comparand;
        this.strictMode = options.strict === true;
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
            // Symmetric with `EqualToRule`: a ref resolving to
            // undefined/null leaves nothing to compare to, so we
            // surface the same "Cannot compare" message rather than
            // pretending the deep-equality holds.
            return "Cannot compare to :reference because it is not provided.";
        }

        if (Bun.deepEquals(value as unknown, resolved as unknown, this.strictMode))
        {
            return true;
        }

        return "Must deep-equal :reference.";
    }
}

/**
 * Inverse of `DeepEqualToRule`. Passes when the value is NOT structurally
 * equal to the comparand.
 *
 * The asymmetry with `DeepEqualToRule` on an absent `FieldReference` is
 * intentional and matches `NotEqualToRule`: an absent reference means
 * there is no value to collide with, so the inequality constraint is
 * vacuously satisfied — pass. See the matching contract on
 * `NotEqualToRule` for the full rationale and regression-test pin.
 */
export class NotDeepEqualToRule<Input> implements ValidationRule<Input>
{
    public readonly name: string = "notDeepEquals";
    private readonly comparand: Input | FieldReference<Input>;
    private readonly strictMode: boolean;

    public constructor(comparand: Input | FieldReference<Input>, options: DeepEqualOptions = {})
    {
        this.comparand = comparand;
        this.strictMode = options.strict === true;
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
            return true;
        }

        if (!Bun.deepEquals(value as unknown, resolved as unknown, this.strictMode))
        {
            return true;
        }

        return "Must not deep-equal :reference.";
    }
}
