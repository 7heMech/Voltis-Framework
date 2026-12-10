import { ArrayField } from "@voltis/modules/Validation/Fields/ArrayField";
import { BooleanField } from "@voltis/modules/Validation/Fields/BooleanField";
import { NumberField } from "@voltis/modules/Validation/Fields/NumberField";
import { ValueCoercer } from "@voltis/modules/Validation/Normalisation/ValueCoercer";
import type { SchemaValidator } from "@voltis/modules/Validation/SchemaValidator";

/**
 * The argv sibling of the HTTP layer's schema-guided form coercion.
 * Argv values are wire-level strings (arrays of them for array fields,
 * booleans for flags), so the coercer walks the schema's TOP-LEVEL
 * fields only — argv is flat by construction — nudging strings to
 * numbers/booleans where the schema expects them.
 *
 * The non-fixing contract matches the form side: an uncoercible
 * string passes through unchanged so the field's own type check fires
 * with a message that references the real input. The coercion tables,
 * however, deliberately diverge: this side is stricter than the HTTP
 * `SchemaGuidedCoercer` — `"Infinity"` / `"1e1000"` stay strings
 * (numbers coerce finite-only) and `""` coerces to `false` for flags,
 * where the form side lets `"Infinity"` become an IEEE number and
 * passes `""` through. Argv is a hand-typed operator boundary;
 * failing closed beats convenience here.
 *
 * TODO (VOLT-370): unify both sides into a single Validation-owned coercer with
 * one canonical table (the schema-guided coercion unification).
 */
export class ArgvSchemaCoercer
{
    public static readonly displayName: string = "ArgvSchemaCoercer";

    public static coerce(
        parsedValues: Readonly<Record<string, unknown>>,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as in `SchemaGuidedCoercer.coerce()`: a concrete schema shape must be free to narrow.
        schema: SchemaValidator<any>
    ): Record<string, unknown>
    {
        const shape = schema.shape as Record<string, unknown>;

        // Null-prototype target + own-key shape lookup are the two halves
        // of the prototype-safety contract shared with the HTTP sibling
        // (`SchemaGuidedCoercer.coerceRecord`): parsed keys are
        // caller-controlled, so a `__proto__` key must land as inert own
        // data (no inherited setter on a null-prototype container), and
        // `shape[fieldName]` must never fall through to `Object.prototype`
        // members masquerading as field validators.
        const coercedValues: Record<string, unknown> = Object.create(null);

        for (const [fieldName, rawValue] of Object.entries(parsedValues))
        {
            const fieldValidator = Object.hasOwn(shape, fieldName) ? shape[fieldName] : undefined;

            coercedValues[fieldName] = ArgvSchemaCoercer.coerceValue(rawValue, fieldValidator);
        }

        return coercedValues;
    }

    private static coerceValue(value: unknown, fieldValidator: unknown): unknown
    {
        if (fieldValidator instanceof ArrayField && Array.isArray(value))
        {
            return value.map((itemValue) => ArgvSchemaCoercer.coerceValue(itemValue, fieldValidator.item));
        }

        if (typeof value !== "string")
        {
            return value;
        }

        if (fieldValidator instanceof NumberField)
        {
            return ValueCoercer.toNumber(value);
        }

        if (fieldValidator instanceof BooleanField)
        {
            return ValueCoercer.toBoolean(value);
        }

        return value;
    }
}
