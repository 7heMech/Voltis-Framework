import { ValidationException } from "@voltis/modules/Http/Exceptions/ValidationException";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import { ErrorBag } from "@voltis/modules/Validation/ErrorBag";
import { FieldValidator } from "@voltis/modules/Validation/FieldValidator";
import type { InferSchema } from "@voltis/modules/Validation/Types/InferSchema";
import { failure, success, type ValidationResult } from "@voltis/modules/Validation/ValidationResult";

/**
 * The shape map a `SchemaValidator` accepts: a record of field validators
 * keyed by output property name.
 */
export type SchemaShape = Record<string, FieldValidator<any, any, any>>;

/**
 * Composes a record of field validators into a single schema.
 *
 * Two entry points:
 *  - `validate(data)` — throws a {@link ValidationException} on failure.
 *  - `validateSafe(data)` — returns a discriminated `ValidationResult`.
 *
 * Phase 1 walks the shape sequentially and writes errors to a single
 * `ErrorBag`. Phase 2 will introduce `.refine()` / `.when()` for cross-field
 * rules and conditional fields, plus async-aware execution.
 */
export class SchemaValidator<Shape extends SchemaShape>
{
    private readonly fields: Shape;
    private readonly customMessages: Readonly<Record<string, string>>;

    public constructor(shape: Shape, customMessages: Readonly<Record<string, string>> = {})
    {
        this.fields = shape;
        this.customMessages = customMessages;
    }

    /**
     * The shape map this schema was constructed with. Exposed so the
     * `RequestValidation` base can swap in custom messages without
     * rebuilding the field tree.
     */
    public get shape(): Shape
    {
        return this.fields;
    }

    /**
     * Run the schema. Throws {@link ValidationException} on failure (with
     * the flat-per-field error shape that `DefaultExceptionHandler`
     * already renders as a 422). Returns the typed validated payload on
     * success.
     */
    public validate(data: unknown): InferSchema<Shape>
    {
        const result = this.validateSafe(data);

        if (result.success)
        {
            return result.data;
        }

        throw new ValidationException(result.errors.all());
    }

    /**
     * Non-throwing counterpart to `validate`. Returns a discriminated
     * union the caller can narrow with `result.success`.
     */
    public validateSafe(data: unknown): ValidationResult<InferSchema<Shape>>
    {
        return this.runWithMessages(data, this.customMessages);
    }

    /**
     * Internal entry point used by `RequestValidation.validateAgainst` so
     * the request class can layer its own `messages()` on top of the
     * schema's.
     */
    public runWithMessages(
        data: unknown,
        customMessages: Readonly<Record<string, string>>
    ): ValidationResult<InferSchema<Shape>>
    {
        const errors = new ErrorBag();

        if (typeof data !== "object" || data === null || Array.isArray(data))
        {
            errors.add("", "Expected an object payload.");
            return failure(errors);
        }

        const inputObject = data as Record<string, unknown>;
        const validated: Record<string, unknown> = {};

        for (const fieldName of Object.keys(this.fields))
        {
            const field = this.fields[fieldName]!;
            const rawValue = inputObject[fieldName];
            const context: ValidationContext = {
                fieldPath: fieldName,
                rootData: data,
                customMessages: customMessages,
            };

            const outcome = field.runValidation(rawValue, context, errors);

            if (outcome.kind === "value")
            {
                validated[fieldName] = outcome.value;
            }
            else if (outcome.kind === "null")
            {
                validated[fieldName] = null;
            }
            // 'absent': key omitted from output.
            // 'error': field already wrote into the ErrorBag.
        }

        if (errors.isEmpty())
        {
            return success(validated as InferSchema<Shape>);
        }

        return failure(errors);
    }
}
