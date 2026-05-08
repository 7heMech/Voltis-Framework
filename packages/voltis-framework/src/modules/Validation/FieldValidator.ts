import type { ErrorBag } from "@voltis/modules/Validation/ErrorBag";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import type { ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";
import { RuleRunner } from "@voltis/modules/Validation/RuleRunner";

/**
 * The outcome of validating a single field. `SchemaValidator` reads this to
 * decide whether to write the value into the validated payload, omit the
 * key entirely (for absent optional fields), or skip writing because the
 * field already failed.
 */
export type FieldValidationOutcome<Output> =
    | { readonly kind: "value"; readonly value: Output }
    | { readonly kind: "null" }
    | { readonly kind: "absent" }
    | { readonly kind: "error" };

/**
 * Abstract chainable base for every field validator (StringField, NumberField,
 * etc).
 *
 * The two boolean generics (`IsOptional`, `IsNullable`) are pure type-level
 * flags read by `InferSchema<Shape>` to decide whether a field's key is
 * optional in the inferred output and whether `null` is a valid value. They
 * never affect the runtime `Output` type — that stays the field's "happy"
 * shape (e.g. `string`, `number`, `Date`).
 *
 * Subclasses must implement `checkType(value)` — the type narrowing step
 * that runs before any rules. They also typically expose chain methods
 * (`.min`, `.max`, `.email`, ...) that push rules onto `validationRules`.
 *
 * Phase 1 keeps the entire pipeline synchronous. Phase 2 will introduce an
 * async-aware variant of `runValidation` for rules that need to hit the
 * database or any other async resource.
 */
export abstract class FieldValidator<Output, IsOptional extends boolean = false, IsNullable extends boolean = false>
{
    // Type-only phantom markers used by `InferSchema` to extract the
    // Output / IsOptional / IsNullable generics from a concrete field
    // instance. The `declare` modifier ensures no JS is emitted for these
    // names — they exist purely at the type level. Naming uses the
    // `voltis...` prefix to make the framework origin obvious in editor
    // hovers without colliding with anything in userland.
    public declare readonly voltisOutputType: Output;
    public declare readonly voltisIsOptional: IsOptional;
    public declare readonly voltisIsNullable: IsNullable;

    protected validationRules: ValidationRule<Output>[] = [];
    protected optionalField: boolean = false;
    protected nullableField: boolean = false;
    protected hasDefaultValue: boolean = false;
    protected defaultValue: Output | undefined = undefined;
    protected customValidator: ((value: Output) => true | string) | null = null;

    /**
     * Subclasses implement this to verify that `value` is the correct
     * runtime shape (e.g. typeof === "string"). Return `null` to allow rules
     * to run, or a failure message to short-circuit with a type error.
     */
    protected abstract checkType(value: unknown): string | null;

    /**
     * Push a rule onto this field's pipeline. Called by subclass chain
     * methods (`.min`, `.max`, etc).
     */
    protected pushRule(rule: ValidationRule<Output>): void
    {
        this.validationRules.push(rule);
    }

    /**
     * Run the entire pipeline (presence/null handling → type check → rules
     * → custom validator) against a raw value.
     *
     * Internal — call sites are `SchemaValidator` and the top-level helpers.
     */
    public runValidation(rawValue: unknown, context: ValidationContext, errors: ErrorBag): FieldValidationOutcome<Output>
    {
        let value: unknown = rawValue;

        if (value === null)
        {
            if (this.nullableField)
            {
                return { kind: "null" };
            }

            if (this.optionalField && !this.hasDefaultValue)
            {
                return { kind: "absent" };
            }

            errors.add(context.fieldPath, this.resolveBuiltInMessage(context, "null", "This field must not be null."));
            return { kind: "error" };
        }

        if (value === undefined)
        {
            if (this.hasDefaultValue)
            {
                value = this.defaultValue;
            }
            else if (this.optionalField)
            {
                return { kind: "absent" };
            }
            else
            {
                errors.add(context.fieldPath, this.resolveBuiltInMessage(context, "required", "This field is required."));
                return { kind: "error" };
            }
        }

        const typeError = this.checkType(value);

        if (typeError !== null)
        {
            errors.add(context.fieldPath, this.resolveBuiltInMessage(context, "type", typeError));
            return { kind: "error" };
        }

        const typedValue = value as Output;
        const errorsBeforeRules = errors.has(context.fieldPath);

        const runner = new RuleRunner();
        runner.run<Output>(this.validationRules, typedValue, context, errors);

        if (this.customValidator !== null)
        {
            const customResult = this.customValidator(typedValue);

            if (customResult !== true)
            {
                const overrideKey = `${context.fieldPath}.custom`;
                const message = context.customMessages[overrideKey] ?? customResult;
                errors.add(context.fieldPath, message);
            }
        }

        if (!errorsBeforeRules && errors.has(context.fieldPath))
        {
            return { kind: "error" };
        }

        return { kind: "value", value: typedValue };
    }

    /**
     * Whether this field's KEY is optional in the inferred output type.
     * Read by `SchemaValidator` purely for runtime presence handling. The
     * type-level signal flows through the `IsOptional` generic.
     */
    public isOptional(): boolean
    {
        return this.optionalField;
    }

    /**
     * Whether `null` is an accepted value for this field.
     */
    public isNullable(): boolean
    {
        return this.nullableField;
    }

    /**
     * Resolve the message used for built-in field-level errors (presence,
     * null rejection, type check). Userland can override these via the
     * RequestValidation `messages()` map using the convention
     * `<fieldPath>.required`, `<fieldPath>.null`, `<fieldPath>.type` —
     * mirroring the `<fieldPath>.<ruleName>` convention used by the
     * RuleRunner for rule failures.
     */
    private resolveBuiltInMessage(context: ValidationContext, messageKey: string, fallback: string): string
    {
        const overrideKey = `${context.fieldPath}.${messageKey}`;
        return context.customMessages[overrideKey] ?? fallback;
    }
}
