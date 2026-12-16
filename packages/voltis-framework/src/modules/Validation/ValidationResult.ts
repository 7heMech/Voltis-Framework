import { ErrorBag } from "#voltis/modules/Validation/ErrorBag";

/**
 * Discriminated-union result of a non-throwing validation call
 * (`v.validateWithoutThrow(...)`, `SchemaValidator.validateWithoutThrow(...)`).
 *
 * Use the `success` flag to narrow:
 *
 * ```ts
 * const result = schema.validateWithoutThrow(data);
 * if (result.success)
 * {
 *     result.data; // the schema's inferred payload type (plus null /
 *                  // undefined when the schema itself is nullable / optional)
 * }
 * else
 * {
 *     result.errors.all(); // ErrorBag
 * }
 * ```
 */
export type ValidationSuccess<DataType> = {
    readonly success: true;
    readonly data: DataType;
};

export type ValidationFailureResult = {
    readonly success: false;
    readonly errors: ErrorBag;
};

export type ValidationResult<DataType> = ValidationSuccess<DataType> | ValidationFailureResult;

export function success<DataType>(data: DataType): ValidationSuccess<DataType>
{
    return { success: true, data: data };
}

export function failure(errors: ErrorBag): ValidationFailureResult
{
    return { success: false, errors: errors };
}
