import type { FieldValidator } from "#voltis/modules/Validation/FieldValidator";

/**
 * Type-level inference for the single-field input accessors
 * (`QueryInputs.as`, `BodyInputs.as`, `HttpRequest.paramAs` and their
 * `tryAs` / `tryParamAs` counterparts).
 *
 * Resolves to the validator's `Output` widened by its `IsOptional` /
 * `IsNullable` flags — the same widening `InferSchema` performs at the
 * whole-schema level, applied to a single field. The four-way matrix:
 *
 *  - required, not nullable → `Output`
 *  - required, nullable     → `Output | null`
 *  - optional, not nullable → `Output | undefined`
 *  - optional, nullable     → `Output | null | undefined`
 *
 * Lives in its own file rather than co-located with `QueryInputs`
 * because it is the public return-type contract for every single-field
 * input accessor in the HTTP module — keeping it stand-alone avoids
 * implying that any one of those accessors "owns" the type.
 */
export type InferAsOutput<Field> =
    Field extends FieldValidator<infer Output, infer IsOptional, infer IsNullable>
        ? IsOptional extends true
            ? (IsNullable extends true ? Output | null | undefined : Output | undefined)
            : (IsNullable extends true ? Output | null : Output)
        : never;
