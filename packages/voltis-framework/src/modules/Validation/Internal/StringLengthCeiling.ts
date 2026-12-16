import type { FieldValueViolation } from "#voltis/modules/Validation/FieldValidator";
import { getGlobalMaxStringLength } from "#voltis/modules/Validation/Internal/GlobalValidationConfigAccessor";
import { countStringLength } from "#voltis/modules/Validation/Internal/stringLength";
import { LengthUnit } from "#voltis/modules/Validation/LengthUnit";

/**
 * The limits one string field declares, which decide the ceiling it is
 * held to. `null` means the field declares none.
 */
export type StringCeilingLimits = {
    // The `maxBytes` option the field was built with.
    readonly maxBytes: number | null;

    // The bound its last `.max(n)` or `.size(n)` declared, in that call's own unit.
    readonly declaredMaximumLength: number | null;
};

/**
 * The size check a string field runs after its type check and before
 * any of its rules, so an oversized value is refused with one error
 * before a pattern, a database rule or a hash reads it.
 *
 * A field built with `v.string({ maxBytes })` is held to that many
 * UTF-8 bytes. Any other string field is held to the framework's
 * `validation.maxStringLength`, in characters (Unicode code points),
 * raised to the `n` of the field's own `.max(n)` or `.size(n)` when
 * that is higher, whatever unit `n` counts in: the field has declared
 * its own bound, so the framework's steps aside, and a lower bound is
 * left to the field's rule. A bound in bytes or code units holds no
 * more than `n` characters; a bound in graphemes can hold more, since
 * one grapheme can be several characters.
 *
 * A field with `maxBytes` is not also held to the character ceiling:
 * every character takes at least one byte, so the byte limit already
 * bounds the count of characters.
 *
 * The UTF-16 length of the value bounds both counts from either side,
 * so a value far over or well under a limit is decided without
 * counting, and the count is only made for a value close to the limit.
 */
export class StringLengthCeiling
{
    public static readonly displayName: string = "StringLengthCeiling";

    /** What makes `value` too large for a field with `limits`, or `null` when it is within them. */
    public static findViolation(value: string, limits: StringCeilingLimits): FieldValueViolation | null
    {
        if (limits.maxBytes !== null)
        {
            return StringLengthCeiling.findByteViolation(value, limits.maxBytes);
        }

        const frameworkCeiling = getGlobalMaxStringLength();
        const effectiveCeiling = limits.declaredMaximumLength === null
            ? frameworkCeiling
            : Math.max(frameworkCeiling, limits.declaredMaximumLength);

        return StringLengthCeiling.findCharacterViolation(value, effectiveCeiling);
    }

    private static findCharacterViolation(value: string, maximumCharacters: number): FieldValueViolation | null
    {
        if (StringLengthCeiling.hasMoreCharactersThan(value, maximumCharacters) === false)
        {
            return null;
        }

        return {
            messageKey: "maxStringLength",
            fallbackMessage: `The :attribute field cannot be longer than ${maximumCharacters} characters.`,
        };
    }

    private static findByteViolation(value: string, maximumBytes: number): FieldValueViolation | null
    {
        if (StringLengthCeiling.takesMoreBytesThan(value, maximumBytes) === false)
        {
            return null;
        }

        return {
            messageKey: "maxBytes",
            fallbackMessage: `The :attribute field cannot be larger than ${maximumBytes} bytes.`,
        };
    }

    private static hasMoreCharactersThan(value: string, maximumCharacters: number): boolean
    {
        // A code point is one or two UTF-16 code units.
        if (value.length <= maximumCharacters)
        {
            return false;
        }

        if (value.length > maximumCharacters * 2)
        {
            return true;
        }

        return countStringLength(value, LengthUnit.CodePoints) > maximumCharacters;
    }

    private static takesMoreBytesThan(value: string, maximumBytes: number): boolean
    {
        // A UTF-16 code unit takes one to three UTF-8 bytes: a lone
        // surrogate is written as U+FFFD, which takes three.
        if (value.length > maximumBytes)
        {
            return true;
        }

        if (value.length * 3 <= maximumBytes)
        {
            return false;
        }

        return countStringLength(value, LengthUnit.Bytes) > maximumBytes;
    }
}
