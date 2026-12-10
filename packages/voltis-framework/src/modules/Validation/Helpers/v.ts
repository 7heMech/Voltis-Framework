import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { ArrayField } from "@voltis/modules/Validation/Fields/ArrayField";
import { BooleanField } from "@voltis/modules/Validation/Fields/BooleanField";
import { DurationField, type DurationFieldOptions } from "@voltis/modules/Validation/Fields/DurationField";
import { EnumField } from "@voltis/modules/Validation/Fields/EnumField";
import { FieldValidator } from "@voltis/modules/Validation/FieldValidator";
import { FileField } from "@voltis/modules/Validation/Fields/FileField";
import { InstantField, type InstantFieldOptions } from "@voltis/modules/Validation/Fields/InstantField";
import { LocalDateField, type LocalDateFieldOptions } from "@voltis/modules/Validation/Fields/LocalDateField";
import { LocalDateTimeField, type LocalDateTimeFieldOptions } from "@voltis/modules/Validation/Fields/LocalDateTimeField";
import { LocalTimeField, type LocalTimeFieldOptions } from "@voltis/modules/Validation/Fields/LocalTimeField";
import { NumberField } from "@voltis/modules/Validation/Fields/NumberField";
import { PasswordField } from "@voltis/modules/Validation/Fields/PasswordField";
import { PhoneField } from "@voltis/modules/Validation/Fields/PhoneField";
import { StringField, type StringFieldOptions } from "@voltis/modules/Validation/Fields/StringField";
import { ZonedDateTimeField, type ZonedDateTimeFieldOptions } from "@voltis/modules/Validation/Fields/ZonedDateTimeField";
import { getGlobalRuleRegistry } from "@voltis/modules/Validation/Internal/GlobalRuleRegistryAccessor";
import { FieldReference } from "@voltis/modules/Validation/Refs/FieldReference";
import { type RuleClass } from "@voltis/modules/Validation/Registry/RuleRegistry";
import { SchemaValidator, type SchemaShape } from "@voltis/modules/Validation/SchemaValidator";
import type { InferSchemaOutput } from "@voltis/modules/Validation/Types/InferSchema";
import type { ValidationResult } from "@voltis/modules/Validation/ValidationResult";

/**
 * The `v` namespace — userland's primary entry point into the validation
 * module.
 *
 * Designed to read like a tiny DSL:
 *
 * ```ts
 * v.schema({
 *     name:  v.string().required().min(2).max(100),
 *     email: v.string().required().email(),
 *     age:   v.number().integer().between(18, 120),
 * });
 * ```
 *
 * Object-literal members use the explicit `key: function(...)` form per
 * the project's coding style — no shorthand methods. `array` uses the
 * named-function-reference form (`array: arrayField`) because its two
 * argument shapes (FieldValidator vs SchemaShape) need TypeScript
 * overload signatures that can't be expressed inline.
 */
export const v = {
    /**
     * A string field. `options.maxBytes` holds the value to that many
     * UTF-8 bytes in place of the framework's `validation.maxStringLength`
     * ceiling, which counts characters.
     */
    string: function(options?: StringFieldOptions): StringField
    {
        return new StringField(options);
    },

    number: function(): NumberField
    {
        return new NumberField();
    },

    boolean: function(): BooleanField
    {
        return new BooleanField();
    },

    array: arrayField,

    enum: function<Allowed extends string>(values: readonly Allowed[]): EnumField<Allowed>
    {
        return new EnumField<Allowed>(values);
    },

    instant: function(options?: InstantFieldOptions): InstantField
    {
        return new InstantField(options);
    },

    localDate: function(options?: LocalDateFieldOptions): LocalDateField
    {
        return new LocalDateField(options);
    },

    localTime: function(options?: LocalTimeFieldOptions): LocalTimeField
    {
        return new LocalTimeField(options);
    },

    localDateTime: function(options?: LocalDateTimeFieldOptions): LocalDateTimeField
    {
        return new LocalDateTimeField(options);
    },

    zonedDateTime: function(options?: ZonedDateTimeFieldOptions): ZonedDateTimeField
    {
        return new ZonedDateTimeField(options);
    },

    duration: function(options?: DurationFieldOptions): DurationField
    {
        return new DurationField(options);
    },

    password: function(): PasswordField
    {
        return new PasswordField();
    },

    /**
     * Not supported yet: throws `FileFieldNotSupportedError`. Leave a
     * file out of the schema and read it with `request.body.get()`
     * until file-upload validation ships.
     */
    file: function(): FileField
    {
        return new FileField();
    },

    /**
     * Not supported yet: throws `PhoneFieldNotSupportedError`. Validate
     * a phone number with `v.string()`, a length limit and a pattern or
     * rule of your own until phone-number validation ships.
     */
    phone: function(): PhoneField
    {
        return new PhoneField();
    },

    /**
     * Compose a record of field validators into a schema.
     *
     * The optional second and third arguments supply schema-local
     * custom messages and attribute overrides without needing to
     * subclass `RequestValidation`. Keys follow the same
     * `<fieldPath>.<ruleName>` convention used by
     * `RequestValidation.messages()` — see
     * [docs/validation/messages-and-errors.md](../../../docs/validation/messages-and-errors.md)
     * for the lookup order and wildcard rules. Both maps are passed
     * straight through to `SchemaValidator`, which prefixes any keys
     * with the schema's mount path when used as a nested field, so
     * the same entries work whether the schema is the top-level
     * validator or dropped inside another schema.
     */
    schema: function<Shape extends SchemaShape>(
        shape: Shape,
        customMessages: Readonly<Record<string, string>> = {},
        attributeOverrides: Readonly<Record<string, string>> = {}
    ): SchemaValidator<Shape>
    {
        return new SchemaValidator(shape, customMessages, attributeOverrides);
    },

    /**
     * Returns a `FieldReference` that any comparison-style rule
     * (`equalTo`, `greaterThan`, `after`, `min`, `between`, etc.)
     * accepts in place of a literal. Resolved against the root data
     * at validation time.
     */
    ref: function<TargetType = unknown>(path: string): FieldReference<TargetType>
    {
        return new FieldReference<TargetType>(path);
    },

    /**
     * Top-level throwing validator. Use when you want
     * `ValidationException` to bubble up to the framework's exception
     * handler (e.g. in a controller without a dedicated
     * RequestValidation class).
     *
     * Accepts a bare shape or a prebuilt schema — including a
     * root-`.optional()` / `.nullable()` schema, whose flags flow into
     * the payload type (`| undefined` / `| null`) exactly as they do on
     * `SchemaValidator.validate` itself. A bare shape leaves the flags
     * at their `false` defaults, so its payload stays the plain object.
     */
    validate: async function<
        Shape extends SchemaShape,
        IsOptional extends boolean = false,
        IsNullable extends boolean = false
    >(
        data: unknown,
        shape: Shape | SchemaValidator<Shape, IsOptional, IsNullable>
    ): Promise<InferSchemaOutput<Shape, IsOptional, IsNullable>>
    {
        const validator = shape instanceof SchemaValidator ? shape : new SchemaValidator(shape);
        const result = await validator.validateWithoutThrow(data);

        if (result.success)
        {
            return result.data;
        }

        throw new ValidationException(result.errors.all());
    },

    /**
     * Non-throwing counterpart of `validate`. Returns a discriminated
     * `ValidationResult` union — narrow with `if (result.success)` to
     * access `data`, else inspect `result.errors`.
     *
     * "Without throw" is the only thing this changes relative to
     * `validate(...)`. It does NOT sanitise input or transform output;
     * `result.data` on success is byte-identical to what `validate`
     * would return.
     */
    validateWithoutThrow: async function<
        Shape extends SchemaShape,
        IsOptional extends boolean = false,
        IsNullable extends boolean = false
    >(
        data: unknown,
        shape: Shape | SchemaValidator<Shape, IsOptional, IsNullable>
    ): Promise<ValidationResult<InferSchemaOutput<Shape, IsOptional, IsNullable>>>
    {
        const validator = shape instanceof SchemaValidator ? shape : new SchemaValidator(shape);
        return await validator.validateWithoutThrow(data);
    },

    /**
     * Register a named rule on the framework-global `RuleRegistry`.
     * Convenience wrapper for the service-provider pattern; equivalent
     * to resolving `RuleRegistry` from the container and calling
     * `register(name, RuleClass)` directly.
     *
     * Throws when called before the framework has booted (i.e. before
     * `ValidationFrameworkModule.register` has run), since the
     * registry singleton isn't published yet.
     */
    extend: function(name: string, ruleClass: RuleClass): void
    {
        const registry = getGlobalRuleRegistry();

        if (registry === null)
        {
            throw new Error("v.extend() called before the framework has booted. Use container.resolve('RuleRegistry') in a service provider's boot() instead.");
        }

        registry.register(name, ruleClass);
    },
} as const;

/**
 * `v.array(...)` accepts either:
 *  - an existing `FieldValidator` (e.g. `v.string()` for arrays of
 *    primitives, or `v.schema({...})` for arrays of objects), or
 *  - a plain `SchemaShape` object (e.g. `{ name: v.string() }`) which
 *    is auto-wrapped in `v.schema(...)` for the common
 *    array-of-objects case.
 *
 * The shorthand is purely sugar — both forms produce identical runtime
 * behaviour and identical error paths (`tags.0.name`, etc.). Detection
 * is `arg instanceof FieldValidator`; anything else is treated as a
 * shape.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- accepts every field validator, whatever its output and flags; `Item` keeps the exact type.
function arrayField<Item extends FieldValidator<any, any, any>>(item: Item): ArrayField<Item>;
function arrayField<Shape extends SchemaShape>(shape: Shape): ArrayField<SchemaValidator<Shape>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the implementation signature, which callers never see, must cover both overloads above.
function arrayField(arg: FieldValidator<any, any, any> | SchemaShape): ArrayField<any>
{
    if (arg instanceof FieldValidator)
    {
        return new ArrayField(arg);
    }

    return new ArrayField(new SchemaValidator(arg as SchemaShape));
}
