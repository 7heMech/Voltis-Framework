import type { FieldValidator } from "#voltis/modules/Validation/FieldValidator";
import type { SchemaValidator } from "#voltis/modules/Validation/SchemaValidator";
import type { ValidationDefinition } from "#voltis/modules/Validation/ValidationDefinition";

/**
 * Type-level inference engine for the validation module.
 *
 * The pieces:
 *  - `InferFieldOutput<Field>` extracts the runtime Output of a single
 *    field, accounting for `.nullable()` (adds `| null` to the type).
 *  - `InferSchema<Shape>` walks a `{ key: FieldValidator }` shape and
 *    produces the validated payload type, splitting into required keys
 *    and optional keys based on each field's IsOptional flag.
 *  - `InferSchemaOutput<Shape, IsOptional, IsNullable>` is the data type
 *    of a top-level schema run: `InferSchema` widened by the schema's
 *    OWN `.optional()` / `.nullable()` modifiers.
 *  - `InferValidation<DefinitionType>` extracts the validated payload
 *    type from any `ValidationDefinition` subclass; `InferRequest` is
 *    its HTTP-named alias — what `request.validate(...)` returns.
 *
 * The phantom markers (`voltisOutputType`, `voltisIsOptional`,
 * `voltisIsNullable`) on `FieldValidator` exist only so these conditional
 * types can `infer` reliably even after a long chain of subclass
 * narrowings.
 */

type ExtractOutputType<Field> =
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- wildcards: the slots this type does not infer match any value.
    Field extends FieldValidator<infer OutputType, any, any> ? OutputType : never;

type ExtractIsOptional<Field> =
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- wildcards, as above.
    Field extends FieldValidator<any, infer IsOptionalFlag, any> ? IsOptionalFlag : never;

type ExtractIsNullable<Field> =
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- wildcards, as above.
    Field extends FieldValidator<any, any, infer IsNullableFlag> ? IsNullableFlag : never;

export type InferFieldOutput<Field> =
    ExtractIsNullable<Field> extends true
        ? ExtractOutputType<Field> | null
        : ExtractOutputType<Field>;

type RequiredShapeKeys<Shape> = {
    [Key in keyof Shape]: ExtractIsOptional<Shape[Key]> extends true ? never : Key
}[keyof Shape];

type OptionalShapeKeys<Shape> = {
    [Key in keyof Shape]: ExtractIsOptional<Shape[Key]> extends true ? Key : never
}[keyof Shape];

/**
 * Flatten an intersection (`A & B`) into a single object literal type so
 * editor hovers show `{ name: string; age?: number }` rather than the raw
 * intersection. Cosmetic but valuable for DX.
 */
type Pretty<Target> = { [Key in keyof Target]: Target[Key] } & {};

export type InferSchema<Shape> = Pretty<
    & { [Key in RequiredShapeKeys<Shape>]: InferFieldOutput<Shape[Key]> }
    & { [Key in OptionalShapeKeys<Shape>]?: InferFieldOutput<Shape[Key]> }
>;

/**
 * The data type a top-level schema run resolves with — `InferSchema`
 * widened by the schema's own modifiers. A `.nullable()` schema run
 * against `null` succeeds with `null` as the validated payload, and an
 * `.optional()` schema run against `undefined` (or against `null` when
 * nullable is off — the documented top-level conflation) succeeds with
 * `undefined` — so the data type carries `| null` / `| undefined`
 * exactly when the corresponding schema-level flag is set.
 *
 * The tuple wrapping makes the conditionals non-distributive: a flag
 * that is merely *unresolved* (`boolean`, from a loosely-annotated
 * `SchemaValidator`) must not widen the data type — only a literal
 * `true` proves the modifier was actually applied.
 */
export type InferSchemaOutput<
    Shape,
    IsOptional extends boolean,
    IsNullable extends boolean
> =
    | InferSchema<Shape>
    | ([IsOptional] extends [true] ? undefined : never)
    | ([IsNullable] extends [true] ? null : never);

/**
 * Extract the validated payload type from any `ValidationDefinition`
 * subclass — fully inferred from the schema declared inside the class.
 * Both channel entry points resolve to this: `request.validate(...)`
 * on HTTP and `input.validate(...)` on the console.
 */
export type InferValidation<DefinitionType extends ValidationDefinition> =
    ReturnType<DefinitionType["schema"]> extends SchemaValidator<
        infer Shape,
        infer IsOptional extends boolean,
        infer IsNullable extends boolean
    >
        ? InferSchemaOutput<Shape, IsOptional, IsNullable>
        : never;

/**
 * HTTP-named alias of {@link InferValidation}, kept as the public name
 * userland form-request code imports.
 */
export type InferRequest<RequestType extends ValidationDefinition> = InferValidation<RequestType>;
