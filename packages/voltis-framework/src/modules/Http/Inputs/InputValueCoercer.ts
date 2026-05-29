import { BooleanField } from "@voltis/modules/Validation/Fields/BooleanField";
import type { FieldValidator } from "@voltis/modules/Validation/FieldValidator";
import { NumberField } from "@voltis/modules/Validation/Fields/NumberField";

/**
 * Pre-coerces stringly-typed values (from query strings and form-encoded
 * request bodies) into the runtime shape the target field validator
 * expects, without bypassing or weakening the validator's own checks.
 *
 * Why this exists: query strings and `application/x-www-form-urlencoded`
 * bodies are wire-level untyped — `?page=5` arrives as the literal
 * string `"5"`, not the number `5`. Voltis's `NumberField` and
 * `BooleanField` are deliberately strict (see the comment headers on
 * each — "No string-to-number coercion", "no truthy/falsy or
 * string-to-boolean coercion"), so handing the raw string straight to
 * `v.number().integer()` would reject every numeric query parameter as
 * a type error.
 *
 * The framework's existing answer for that strictness is "normalise in
 * `RequestValidation.prepare(...)`", which works well for full
 * form-request schemas but defeats the purpose of the ad-hoc
 * `request.query.as(...)` / `request.body.as(...)` accessors. This
 * coercer is the single-field equivalent: a small, deliberate layer
 * that turns wire-level strings into the typed shape the validator
 * needs, and *only* for the types where the wire format guarantees
 * loss (`NumberField`, `BooleanField`).
 *
 * Crucially, coercion never silently fixes invalid input:
 * - If the string isn't a syntactically valid number (`"abc"` for
 *   `NumberField`), we return the original string so the validator's
 *   type check still rejects it with its real error message.
 * - The accepted boolean token set is closed: `"true"`/`"1"`/`"yes"`/
 *   `"on"` for true; `"false"`/`"0"`/`"no"`/`"off"` for false. Anything
 *   else passes through unchanged so the validator rejects it.
 * - JSON body values already arrive with the right type, so coercion
 *   short-circuits whenever the value is not a string. That is what
 *   lets `BodyInputs.as(...)` use this same helper unconditionally for
 *   both JSON and form-encoded bodies without flipping behavior
 *   based on Content-Type.
 *
 * Field types that already accept strings on the wire (`StringField`,
 * `EnumField`, the temporal fields like `InstantField`, etc.) pass
 * through this helper untouched — their own `checkType` / `parse`
 * paths handle the string input correctly.
 */
export class InputValueCoercer
{
    private static readonly truthyTokens: ReadonlySet<string> = new Set([
        "true",
        "1",
        "yes",
        "on",
    ]);

    private static readonly falsyTokens: ReadonlySet<string> = new Set([
        "false",
        "0",
        "no",
        "off",
    ]);

    /**
     * Returns the value coerced to the runtime shape the validator
     * expects when coercion is both possible and lossless; otherwise
     * returns the value unchanged so the validator's own type check
     * fires with its real, field-specific error message.
     *
     * Three distinct "leave it alone" paths, deliberately separated
     * so each one's intent is obvious at the branch point:
     *
     *   1. The value isn't a string — JSON bodies, File parts, etc.
     *      arrive pre-typed, so coercion is a no-op.
     *   2. The validator type isn't one of the two with documented
     *      wire-level loss (`NumberField`, `BooleanField`). Every
     *      other field type (`StringField`, `EnumField`, temporal
     *      fields, ...) accepts strings natively.
     *   3. The string couldn't be coerced cleanly — e.g. `"abc"` for
     *      a `NumberField`, or `"maybe"` for a `BooleanField`. We
     *      return the raw string and let the validator reject it
     *      rather than silently substituting a default.
     */
    public static coerceForValidator(
        value: unknown,
        validator: FieldValidator<unknown, boolean, boolean>
    ): unknown
    {
        if (typeof value !== "string")
        {
            return value;
        }

        if (validator instanceof NumberField)
        {
            const coerced = InputValueCoercer.tryCoerceNumber(value);
            return coerced ?? value;
        }

        if (validator instanceof BooleanField)
        {
            const coerced = InputValueCoercer.tryCoerceBoolean(value);
            return coerced ?? value;
        }

        return value;
    }

    /**
     * Attempts to parse `value` as a finite-or-infinite number.
     * Returns `null` to signal "this string is not numeric" so the
     * caller knows to pass the raw value through to the validator
     * instead.
     *
     * Two JavaScript quirks share the same defense here: both
     * `Number("")` and `Number("   ")` (any whitespace-only string)
     * return `0`, not `NaN`. Without a guard, a permissive
     * `v.number()` would silently accept `?page=` and `?page=%20%20`
     * as the integer zero — a class of bug where missing-but-present
     * input becomes a valid-looking default. The trimmed-length
     * check catches both cases together and lets the validator's
     * type rejection fire on the raw string instead. Non-empty
     * trimmed values still flow through `Number(value)`, which
     * itself tolerates surrounding whitespace (`Number(" 5 ")` is
     * `5`), so `?page= 5 ` continues to coerce cleanly.
     */
    private static tryCoerceNumber(value: string): number | null
    {
        if (value.trim().length === 0)
        {
            return null;
        }

        const parsed = Number(value);

        if (Number.isNaN(parsed))
        {
            return null;
        }

        return parsed;
    }

    /**
     * Attempts to parse `value` against the closed truthy/falsy token
     * sets defined above. Returns `null` to signal "this string is
     * not a recognised boolean token" so the caller knows to pass
     * the raw value through to the validator instead.
     *
     * Surrounding whitespace is trimmed before matching, mirroring the
     * number path (`Number(" 5 ")` already tolerates padding). No
     * boolean token contains whitespace, so trimming can never produce
     * a false match — it only forgives wire-level padding like
     * `?flag= true ` so both coerced types behave consistently.
     */
    private static tryCoerceBoolean(value: string): boolean | null
    {
        const lowered = value.trim().toLowerCase();

        if (InputValueCoercer.truthyTokens.has(lowered))
        {
            return true;
        }

        if (InputValueCoercer.falsyTokens.has(lowered))
        {
            return false;
        }

        return null;
    }
}
