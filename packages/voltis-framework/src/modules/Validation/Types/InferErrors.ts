import type { ArrayField } from "@voltis/modules/Validation/Fields/ArrayField";
import type { RequestValidation } from "@voltis/modules/Validation/Request/RequestValidation";
import type { SchemaValidator } from "@voltis/modules/Validation/SchemaValidator";

/**
 * Type-level inference for the ERROR shape of a validation schema —
 * the parallel to `InferSchema<Shape>` (which produces the validated
 * payload type) for the failure side of the pipeline.
 *
 * The validation runtime keys errors by dot-notation paths in the
 * `ErrorBag` — `"title"`, `"endsAt"`, `"tags.0"`, `"attendees.0.email"`,
 * `""` for schema-root refinements. `InferErrors<Shape>` walks the
 * same shape `InferSchema<Shape>` walks and produces a typed
 * `Partial<Record<...>>` over every path an error CAN land at, so
 * client code consuming a 422 response (or server code that calls
 * `validateWithoutThrow` and reads the bag directly) gets autocomplete for
 * every possible error key and a compile-time catch when the schema
 * gains or loses a field.
 *
 * The path union mirrors how errors are emitted at runtime:
 *  - Each top-level field contributes its name (`"title"`).
 *  - A nested `SchemaValidator` contributes its own path (e.g.
 *    `"address"` — for type-failure errors on the object as a whole)
 *    AND every inner path (`"address.line1"`, ...).
 *  - An `ArrayField` contributes its own path (`"tags"` — for
 *    array-level rules like `.min` / `.max` / `.unique`) AND the
 *    item's paths indexed by `${number}` (`"tags.0"` matches the
 *    template-literal type `\`tags.${number}\``).
 *  - The schema root itself always contributes `""` for `.refine(...)`
 *    failures with no explicit `field`.
 *
 * Known limitation: refinements that emit at an explicit `field` path
 * whose value DOESN'T match an existing schema field (an arbitrary
 * derived key) are not in the typed union. Stick to existing field
 * paths when configuring `.refine({ field, message })` to keep the
 * types tight.
 */

/**
 * Walk a single field, given the prefix it's mounted at, and produce
 * the union of every error path it can emit.
 *
 * Order of conditional branches matters: `SchemaValidator` and
 * `ArrayField` both extend `FieldValidator`, so we check the more
 * specific shapes first and let everything else fall through to the
 * leaf case (any concrete field — `StringField`, `NumberField`, etc.
 * — emits errors only at its own path).
 */
type FieldErrorPaths<Field, Prefix extends string> =
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a wildcard: a schema field matches whatever its flags.
    Field extends SchemaValidator<infer InnerShape, any, any>
        ? Prefix | SchemaShapeErrorPaths<InnerShape, Prefix>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above, for an array field.
        : Field extends ArrayField<infer ItemField, any, any>
            ? Prefix | FieldErrorPaths<ItemField, `${Prefix}.${number}`>
            : Prefix;

/**
 * Distribute over every key in a `SchemaShape`, prefixing each key
 * with the schema's mount path. The `Prefix extends ''` branch is the
 * root case — top-level keys are emitted bare (`"title"`), not as
 * `".title"` with a leading dot.
 */
type SchemaShapeErrorPaths<Shape, Prefix extends string> = {
    [Key in keyof Shape & string]:
        Prefix extends ""
            ? FieldErrorPaths<Shape[Key], Key>
            : FieldErrorPaths<Shape[Key], `${Prefix}.${Key}`>;
}[keyof Shape & string];

/**
 * The full union of error paths a schema can emit, including `""` for
 * schema-root refinements. Useful as a standalone key type when
 * writing narrowing helpers, custom error renderers, or strongly-typed
 * lookups against an `ErrorBag`.
 */
export type SchemaErrorPath<Shape> = SchemaShapeErrorPaths<Shape, ""> | "";

/**
 * The full error envelope shape — a `Partial<Record<Path, string[]>>`
 * over every path a schema can emit. Mirrors the runtime
 * `ErrorBag.all()` shape (`Record<string, string[]>`) but with typed
 * keys, so frontend code branching on `errors['endsAt']` gets compile-
 * time safety and autocomplete.
 *
 * Use with the `as` escape hatch when reading from a runtime
 * `ErrorBag`:
 *
 * ```ts
 * const result = await schema.validateWithoutThrow(data);
 * if (!result.success)
 * {
 *     const errors = result.errors.all() as InferErrors<typeof schema['shape']>;
 *     errors.title;            // typed: string[] | undefined
 *     errors['attendees.0.email'];  // typed
 * }
 * ```
 *
 * Deeper integration (parameterising `ErrorBag` itself so the cast
 * isn't needed) is deferred to the typed-error-pipeline ticket.
 */
export type InferErrors<Shape> = Partial<Record<SchemaErrorPath<Shape>, string[]>>;

/**
 * Extract the error envelope type from a `RequestValidation` subclass
 * — the parallel to `InferRequest<RequestType>` for the failure side.
 *
 * ```ts
 * type Errors = InferRequestErrors<typeof CreateEventRequest>;
 * // Errors = {
 * //   ''?: string[];
 * //   title?: string[];
 * //   endsAt?: string[];
 * //   [`tags.${number}`]?: string[];
 * //   [`attendees.${number}.email`]?: string[];
 * //   ...
 * // }
 * ```
 *
 * Use this when typing helpers that consume request-validation
 * failures — a frontend hook, a custom controller error renderer, a
 * test fixture builder, etc. The single source of truth is the
 * request class; client and server share types verbatim.
 */
export type InferRequestErrors<RequestType extends RequestValidation> =
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a wildcard: the request's schema matches whatever its flags.
    ReturnType<RequestType["schema"]> extends SchemaValidator<infer Shape, any, any>
        ? InferErrors<Shape>
        : never;
