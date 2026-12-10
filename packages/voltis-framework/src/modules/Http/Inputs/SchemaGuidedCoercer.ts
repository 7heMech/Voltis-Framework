import { InputValueCoercer } from "@voltis/modules/Http/Inputs/InputValueCoercer";
import { ArrayField } from "@voltis/modules/Validation/Fields/ArrayField";
import type { FieldValidator } from "@voltis/modules/Validation/FieldValidator";
import { SchemaValidator, type SchemaShape } from "@voltis/modules/Validation/SchemaValidator";

/**
 * Whole-body, schema-guided coercion for parsed form bodies — the
 * `request.validate(...)` counterpart to the per-field
 * {@link InputValueCoercer} that `body.as(...)` / `query.as(...)` use.
 *
 * Form-encoded and multipart bodies are wire-level untyped: every scalar
 * arrives as a string (`age=30` → `"30"`), while `NumberField` /
 * `BooleanField` are deliberately strict (no string coercion). This class
 * closes that gap for the whole-body validate() path: it walks the parsed
 * (bracket-expanded, transformed) form view alongside the request schema
 * and coerces exactly the string leaves whose target field has documented
 * wire-level loss — `NumberField` and `BooleanField`, via the same
 * `InputValueCoercer` the per-field accessors use. Everything else passes
 * through: strings stay strings, `File` parts keep their original
 * references, and values the schema does not describe are copied as-is.
 *
 * Coercion is **non-fixing** — `InputValueCoercer`'s contract: a string
 * that does not parse cleanly (`"abc"` for a number, `"maybe"` for a
 * boolean) is left unchanged so the field's own type check rejects it
 * with its real error message. The walk can never make invalid input
 * pass; it only removes the string-typing tax from valid form posts.
 *
 * The output is a **fresh, fully mutable tree** built alongside the walk:
 * plain objects and arrays are recreated (null-prototype containers, so a
 * form field literally named `__proto__` / `constructor` lands as inert
 * own data), and only opaque leaves (`File`, class instances) are carried
 * by reference. That freshness is load-bearing: the input view is the
 * shared deep-frozen read-model, and the returned tree is the private
 * mutable snapshot `prepare()` is allowed to reshape — the form-path
 * equivalent of the JSON path's `structuredClone`.
 *
 * Structural mismatches (an object where the schema wants a number, a
 * string where it wants a nested object) are copied through unchanged —
 * the schema reports them with its real errors, exactly as it would for
 * a JSON body of the same shape.
 */
export class SchemaGuidedCoercer
{
    /**
     * Coerce a parsed form-body view against the schema it is about to be
     * validated with, returning the fresh mutable tree described in the
     * class header. The schema parameter is `SchemaValidator<any>` for the
     * same reason `RequestValidation.schema()` declares it: concrete
     * schema shapes must be free to narrow without invariance complaints.
     */
    public static coerce(
        view: Readonly<Record<string, unknown>>,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see this method's docblock: a concrete schema shape must be free to narrow.
        schema: SchemaValidator<any>
    ): Record<string, unknown>
    {
        return SchemaGuidedCoercer.coerceRecord(view, schema.shape as SchemaShape);
    }

    private static coerceRecord(
        record: Readonly<Record<string, unknown>>,
        shape: SchemaShape
    ): Record<string, unknown>
    {
        // Null-prototype target + own-key shape lookup are the two halves of
        // the prototype-safety contract here. Data keys are client-controlled,
        // so a `__proto__` key must land as inert own data (no inherited
        // setter on a null-prototype container), and `shape[key]` must never
        // fall through to `Object.prototype` members masquerading as field
        // validators.
        const coerced: Record<string, unknown> = Object.create(null);

        for (const key of Object.keys(record))
        {
            const field = Object.hasOwn(shape, key) ? shape[key] : null;

            coerced[key] = field !== null && field !== undefined
                ? SchemaGuidedCoercer.coerceValue(record[key], field)
                : SchemaGuidedCoercer.copyValue(record[key]);
        }

        return coerced;
    }

    private static coerceValue(
        value: unknown,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- accepts every field of a schema's shape, whatever its output and flags.
        field: FieldValidator<any, any, any>
    ): unknown
    {
        if (field instanceof SchemaValidator && SchemaGuidedCoercer.isPlainRecord(value))
        {
            return SchemaGuidedCoercer.coerceRecord(value, field.shape as SchemaShape);
        }

        if (field instanceof ArrayField && Array.isArray(value))
        {
            return value.map((item) => SchemaGuidedCoercer.coerceValue(item, field.item));
        }

        if (typeof value === "string")
        {
            return InputValueCoercer.coerceForValidator(value, field);
        }

        // Already-typed values, `File` parts, and shape mismatches (a
        // container where the schema wants a scalar, a scalar where it wants
        // a container) pass through — deep-copied so the snapshot stays fully
        // mutable, with opaque leaves kept by reference.
        return SchemaGuidedCoercer.copyValue(value);
    }

    /**
     * Deep-copy plain containers so no part of the returned snapshot
     * aliases the frozen input view; every other value — primitives, and
     * opaque leaves like `File` that the freezer never froze — is carried
     * as-is.
     */
    private static copyValue(value: unknown): unknown
    {
        if (Array.isArray(value))
        {
            return value.map((item) => SchemaGuidedCoercer.copyValue(item));
        }

        if (SchemaGuidedCoercer.isPlainRecord(value))
        {
            const copied: Record<string, unknown> = Object.create(null);

            for (const key of Object.keys(value))
            {
                copied[key] = SchemaGuidedCoercer.copyValue(value[key]);
            }

            return copied;
        }

        return value;
    }

    private static isPlainRecord(value: unknown): value is Record<string, unknown>
    {
        if (value === null || typeof value !== "object" || Array.isArray(value))
        {
            return false;
        }

        const prototype = Object.getPrototypeOf(value);

        return prototype === null || prototype === Object.prototype;
    }
}
