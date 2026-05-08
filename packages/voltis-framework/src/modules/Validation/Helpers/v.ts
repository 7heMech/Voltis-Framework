import { ValidationException } from "@voltis/modules/Http/Exceptions/ValidationException";
import { StringField } from "@voltis/modules/Validation/Fields/StringField";
import { SchemaValidator, type SchemaShape } from "@voltis/modules/Validation/SchemaValidator";
import type { InferSchema } from "@voltis/modules/Validation/Types/InferSchema";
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
 * });
 * ```
 *
 * Phase 1 exposes the StringField primitive plus `schema`, `validate`, and
 * `validateSafe`. The TODO entries are sketched here so Phase 2 can fill
 * them in without changing any public-API call sites.
 *
 * Note: object-literal members use the explicit `key: function(...)` form
 * per the project's coding style — no shorthand methods.
 */
export const v = {
    string: function(): StringField
    {
        return new StringField();
    },

    schema: function<Shape extends SchemaShape>(shape: Shape): SchemaValidator<Shape>
    {
        return new SchemaValidator(shape);
    },

    /**
     * Top-level throwing validator. Use when you want `ValidationException`
     * to bubble up to the framework's exception handler (e.g. in a
     * controller without a dedicated RequestValidation class).
     */
    validate: function<Shape extends SchemaShape>(data: unknown, shape: Shape | SchemaValidator<Shape>): InferSchema<Shape>
    {
        const validator = shape instanceof SchemaValidator ? shape : new SchemaValidator(shape);
        const result = validator.validateSafe(data);

        if (result.success)
        {
            return result.data;
        }

        throw new ValidationException(result.errors.all());
    },

    /**
     * Non-throwing counterpart of `validate`. Returns a discriminated
     * union — narrow with `if (result.success)` to access `data`, else
     * inspect `result.errors`.
     */
    validateSafe: function<Shape extends SchemaShape>(
        data: unknown,
        shape: Shape | SchemaValidator<Shape>
    ): ValidationResult<InferSchema<Shape>>
    {
        const validator = shape instanceof SchemaValidator ? shape : new SchemaValidator(shape);
        return validator.validateSafe(data);
    },

    // TODO (Phase 2): v.number, v.boolean, v.array, v.enum, v.date, v.password, v.extend.
} as const;
