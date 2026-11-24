import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import { ErrorBag } from "@voltis/modules/Validation/ErrorBag";
import {
    type FieldValidationOutcome,
    FieldValidator,
    type NamedRuleResolver,
    resolveAttributeName,
} from "@voltis/modules/Validation/FieldValidator";
import { formatMessage } from "@voltis/modules/Validation/Helpers/messageFormatter";
import { findCustomMessage } from "@voltis/modules/Validation/Helpers/wildcardMatcher";
import { RuleRunner } from "@voltis/modules/Validation/RuleRunner";
import type { SchemaRefinement } from "@voltis/modules/Validation/Refinement/SchemaRefinement";
import type { InferSchema, InferSchemaOutput } from "@voltis/modules/Validation/Types/InferSchema";
import { failure, success, type ValidationResult } from "@voltis/modules/Validation/ValidationResult";
import { ValidationRun } from "@voltis/modules/Validation/ValidationRun";

/**
 * The shape map a `SchemaValidator` accepts: a record of field
 * validators keyed by output property name. Because `SchemaValidator`
 * itself extends `FieldValidator`, schemas are first-class items —
 * a value in the shape can be any field type, including another
 * schema (nested objects) or an `ArrayField` of schemas.
 */
export type SchemaShape = Record<string, FieldValidator<unknown, boolean, boolean>>;

/**
 * Composes a record of field validators into a single async schema.
 *
 * Three public entry points for top-level use:
 *  - `validate(data)` — throws `ValidationException` on failure.
 *  - `validateWithoutThrow(data)` — returns a discriminated `ValidationResult`
 *    instead of throwing on failure.
 *  - `runWithMessages(data, messages, attributes, resolver)` — internal
 *    entry used by `RequestValidation.validateAgainst` so a request
 *    class can layer its own messages and attribute names on top.
 *
 * Two chain methods configure cross-field behaviour:
 *  - `.bailOnFirstError()` — stops validating remaining fields after
 *    the first field that produces any error.
 *  - `.refine(predicate, failure)` — registers a whole-shape constraint
 *    that runs after all fields succeed (escape hatch for cases that
 *    can't be expressed via `v.ref(...)`).
 *
 * Because `SchemaValidator` extends `FieldValidator`, it ALSO works as
 * a nested field — drop a schema directly into another schema's shape
 * (for object-typed fields) or hand it to `ArrayField` (for arrays of
 * objects). The `executeValidation` override walks the inner fields
 * with prefixed dot-notation paths so errors land at locations like
 * `events.0.attendees.0.email` automatically. Userland messages can
 * target those concrete paths or use wildcard patterns
 * (`events.*.attendees.*.email.email`).
 */
export class SchemaValidator<
    Shape extends SchemaShape,
    IsOptional extends boolean = false,
    IsNullable extends boolean = false
> extends FieldValidator<InferSchema<Shape>, IsOptional, IsNullable>
{
    /** The default message for a top-level schema given no object payload. */
    private static readonly MISSING_PAYLOAD_MESSAGE: string = "Expected an object payload.";

    private readonly fields: Shape;
    private readonly schemaCustomMessages: Readonly<Record<string, string>>;
    private readonly schemaAttributeOverrides: Readonly<Record<string, string>>;
    private readonly refinements: SchemaRefinement<InferSchema<Shape>>[];
    private schemaBailOnFirstField: boolean;

    public constructor(
        shape: Shape,
        customMessages: Readonly<Record<string, string>> = {},
        attributeOverrides: Readonly<Record<string, string>> = {}
    )
    {
        super();
        this.fields = shape;
        this.schemaCustomMessages = customMessages;
        this.schemaAttributeOverrides = attributeOverrides;
        this.refinements = [];
        this.schemaBailOnFirstField = false;
    }

    /**
     * The shape map this schema was constructed with.
     */
    public get shape(): Shape
    {
        return this.fields;
    }

    public required(): SchemaValidator<Shape, false, IsNullable>
    {
        this.markRequired();
        return this as unknown as SchemaValidator<Shape, false, IsNullable>;
    }

    public optional(): SchemaValidator<Shape, true, IsNullable>
    {
        this.markOptional();
        return this as unknown as SchemaValidator<Shape, true, IsNullable>;
    }

    public nullable(): SchemaValidator<Shape, IsOptional, true>
    {
        this.nullableField = true;
        return this as unknown as SchemaValidator<Shape, IsOptional, true>;
    }

    public nullish(): SchemaValidator<Shape, true, true>
    {
        this.markNullish();
        return this as unknown as SchemaValidator<Shape, true, true>;
    }

    public default(value: InferSchema<Shape>): SchemaValidator<Shape, false, IsNullable>
    {
        this.markDefault(value);
        return this as unknown as SchemaValidator<Shape, false, IsNullable>;
    }

    /**
     * Stop validating remaining fields after the first field that
     * produces any error.
     */
    public bailOnFirstError(): this
    {
        this.schemaBailOnFirstField = true;
        return this;
    }

    /**
     * Register a whole-shape refinement. Only fires when every field
     * succeeds (so the predicate sees the typed validated payload).
     * Multiple refinements stack; all are evaluated unless an earlier
     * field-level failure already invalidated the schema.
     *
     * Use refinements only for constraints that genuinely need the
     * whole object in scope. For comparisons between two specific
     * fields, use `v.ref(...)` on a comparison rule instead.
     *
     * The predicate is allowed to be sync or async (returning a
     * Promise). A predicate that throws synchronously or returns a
     * rejected Promise is treated the same as a `false` return — the
     * refinement is recorded as failed at the configured `field`
     * path with the configured `message`, and other refinements
     * still run. Userland doesn't need to wrap predicates in
     * defensive try/catch.
     */
    public refine(
        predicate: (data: InferSchema<Shape>) => boolean | Promise<boolean>,
        failureSpec: { field?: string; message: string }
    ): this
    {
        this.refinements.push({ predicate: predicate, failure: failureSpec });
        return this;
    }

    /**
     * Run the schema. Throws `ValidationException` on failure (with the
     * flat-per-field error shape that `DefaultExceptionHandler` already
     * renders as a 422). Returns the typed validated payload on
     * success — `null` when a `.nullable()` schema receives `null`, and
     * `undefined` when an `.optional()` schema receives no payload, with
     * the return type carrying those members only when the corresponding
     * modifier is set.
     *
     * Use `validateWithoutThrow(data)` when you want the failure
     * surfaced via the return type instead of thrown.
     */
    public async validate(data: unknown): Promise<InferSchemaOutput<Shape, IsOptional, IsNullable>>
    {
        const result = await this.validateWithoutThrow(data);

        if (result.success)
        {
            return result.data;
        }

        throw new ValidationException(result.errors.all());
    }

    /**
     * Non-throwing counterpart to `validate`. Returns a discriminated
     * `ValidationResult` union the caller narrows with `result.success`
     * — useful when the validation failure is part of normal
     * application flow (form re-render, optional pre-flight check)
     * rather than an exceptional condition.
     *
     * The "without throw" is the only thing this method changes
     * relative to `validate(data)`. It does NOT sanitise the input,
     * normalise output, or otherwise transform the data — the
     * `ValidationResult.data` you get on success is identical to what
     * `validate(data)` would return.
     */
    public async validateWithoutThrow(data: unknown): Promise<ValidationResult<InferSchemaOutput<Shape, IsOptional, IsNullable>>>
    {
        return await this.runWithMessages(data, this.schemaCustomMessages, this.schemaAttributeOverrides, null);
    }

    /**
     * Internal entry point used by `RequestValidation.validateAgainst`
     * so the request class can layer its own messages and attribute
     * overrides on top of the schema's. The `resolveNamedRule` argument
     * is supplied by the framework (resolved from the DI container);
     * passing `null` is fine when no `.rule(...)` chain entries exist.
     */
    public async runWithMessages(
        data: unknown,
        customMessages: Readonly<Record<string, string>>,
        attributeOverrides: Readonly<Record<string, string>>,
        resolveNamedRule: NamedRuleResolver | null
    ): Promise<ValidationResult<InferSchemaOutput<Shape, IsOptional, IsNullable>>>
    {
        // Top-level "null body equals no body" coercion: when an
        // optional-but-not-nullable schema is used as the root of a
        // form-request, an HTTP client that posts a JSON `null` body
        // (or a CLI caller that hands us `null` directly) should be
        // treated the same as if no payload arrived — this is the
        // documented top-level contract.
        //
        // The conflation lives here rather than in
        // `executeValidation` so nested fields and nested schemas
        // keep strict, predictable null semantics: a nested
        // `.optional()` (not `.nullable()`) field that receives an
        // explicit `null` produces a real validation error, which is
        // what PATCH-style APIs need to distinguish "clear this
        // value" from "leave it alone".
        //
        // `.nullable()` is intentionally not handled here — a
        // `.nullable()` schema means the caller IS allowed to send
        // `null` as a meaningful value, and the standard pipeline
        // emits `kind:"null"` for it. We only swap `null` for
        // `undefined` when nullable is OFF, which is the only case
        // where the top-level conflation could legitimately apply.
        const coercedData = (data === null && this.optionalField && !this.nullableField)
            ? undefined
            : data;

        const errors = new ErrorBag();
        const rootContext: ValidationContext = {
            fieldPath: "",
            rootData: coercedData,
            attributeName: "",
            attributeOverrides: attributeOverrides,
            customMessages: customMessages,
            validationRun: new ValidationRun(),
        };

        const outcome = await this.runValidation(coercedData, rootContext, errors, resolveNamedRule);

        if (outcome.kind === "value")
        {
            return success(outcome.value);
        }

        if (outcome.kind === "null")
        {
            // The unknown-hop is only because IsNullable is unresolved inside the
            // generic body — this branch runs precisely when the schema is nullable,
            // so `null` genuinely inhabits the output union.
            return success(null as unknown as InferSchemaOutput<Shape, IsOptional, IsNullable>);
        }

        // An `absent` outcome at the top level means the schema was
        // marked `.optional()` and the input was `undefined` (or `null`
        // when the schema is optional but not nullable). This is a
        // clean pass, not a failure — mirror the `null` branch above
        // and surface `undefined` as the validated value. Before this
        // branch existed, an absent outcome fell through to the
        // catch-all `failure(errors)` with an empty ErrorBag, leaving
        // the caller with a `{ success: false, errors: {} }` result
        // indistinguishable from a real validation failure on another
        // code path.
        if (outcome.kind === "absent")
        {
            return success(undefined as unknown as InferSchemaOutput<Shape, IsOptional, IsNullable>);
        }

        return failure(errors);
    }

    protected override checkType(value: unknown): string | null
    {
        if (typeof value !== "object" || value === null || Array.isArray(value))
        {
            return "The :attribute field must be an object.";
        }

        return null;
    }

    protected override cloneEmpty(): SchemaValidator<Shape, IsOptional, IsNullable>
    {
        return new SchemaValidator<Shape, IsOptional, IsNullable>(
            this.fields,
            this.schemaCustomMessages,
            this.schemaAttributeOverrides
        );
    }

    /**
     * Extend the base's clone-state copy with the schema-specific
     * mutable state (registered refinements + the
     * `bailOnFirstError` flag). Called by `applyWhenConditions` after
     * `cloneEmpty` so that a schema used with `.when(...)` keeps its
     * refinements and bail setting in the conditional branch.
     */
    protected override copyBaseStateInto(target: FieldValidator<InferSchema<Shape>, IsOptional, IsNullable>): void
    {
        super.copyBaseStateInto(target);

        if (target instanceof SchemaValidator)
        {
            const schemaTarget = target as SchemaValidator<Shape, IsOptional, IsNullable>;
            schemaTarget.refinements.push(...this.refinements);
            schemaTarget.schemaBailOnFirstField = this.schemaBailOnFirstField;
        }
    }

    /**
     * Override the standard execute pipeline because schemas walk a
     * shape rather than running rules over a single value. The
     * presence / null / default / type-check stages match the base's
     * standard handling — duplicated here because the field-walk
     * replaces the rule-running stage entirely.
     *
     * Schema-owned messages and attribute overrides are prefixed with
     * the current mount path so that, when a schema is dropped inside
     * another schema or array, its `'name.required'` style entries
     * still match the concrete path the inner field actually emits at.
     */
    protected override async executeValidation(
        rawValue: unknown,
        context: ValidationContext,
        errors: ErrorBag,
        resolveNamedRule: NamedRuleResolver | null
    ): Promise<FieldValidationOutcome<InferSchema<Shape>>>
    {
        let value: unknown = rawValue;

        if (value === null)
        {
            if (this.nullableField)
            {
                return { kind: "null" };
            }

            // The top-level "a null POST body equals no body" case for
            // `v.schema().optional()` is handled at the request
            // boundary by `runWithMessages` before this code path
            // runs. Keeping the conflation out of `executeValidation`
            // means nested schemas and top-level schemas no longer
            // share a footgun: nested `null` on a non-nullable schema
            // produces a clean validation error instead of being
            // silently dropped. Its words depend on whether the schema
            // must be sent: see resolveNullRejectionMessage().
            errors.add(context.fieldPath, this.resolveNullRejectionMessage(context, this.requiredMessageFor(context)));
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
                errors.add(context.fieldPath, this.resolveBuiltInMessage(context, "required", this.requiredMessageFor(context)));
                return { kind: "error" };
            }
        }

        const typeError = this.checkType(value);

        if (typeError !== null)
        {
            const fallback = context.fieldPath === ""
                ? SchemaValidator.MISSING_PAYLOAD_MESSAGE
                : typeError;
            errors.add(context.fieldPath, this.resolveBuiltInMessage(context, "type", fallback));
            return { kind: "error" };
        }

        const inputObject = value as Record<string, unknown>;
        const validated: Record<string, unknown> = {};
        let anyFieldFailed = false;
        const errorsBeforeFieldWalk = errors.count();

        const mergedCustomMessages: Record<string, string> = {
            ...this.prefixOwnKeys(this.schemaCustomMessages, context.fieldPath),
            ...context.customMessages,
        };
        const mergedAttributes: Record<string, string> = {
            ...this.prefixOwnKeys(this.schemaAttributeOverrides, context.fieldPath),
            ...context.attributeOverrides,
        };

        for (const fieldName of Object.keys(this.fields))
        {
            const field = this.fields[fieldName]!;
            const fieldRaw = inputObject[fieldName];
            const childPath = context.fieldPath === ""
                ? fieldName
                : `${context.fieldPath}.${fieldName}`;
            const childContext: ValidationContext = {
                ...context,
                fieldPath: childPath,
                attributeName: resolveAttributeName(childPath, mergedAttributes),
                attributeOverrides: mergedAttributes,
                customMessages: mergedCustomMessages,
            };

            const outcome = await field.runValidation(fieldRaw, childContext, errors, resolveNamedRule);

            if (outcome.kind === "value")
            {
                validated[fieldName] = outcome.value;
            }
            else if (outcome.kind === "null")
            {
                validated[fieldName] = null;
            }
            else if (outcome.kind === "error")
            {
                anyFieldFailed = true;

                if (this.schemaBailOnFirstField)
                {
                    break;
                }
            }
            // 'absent' — key omitted from output; not a failure.
        }

        if (anyFieldFailed)
        {
            return { kind: "error" };
        }

        await this.runRefinements(validated as InferSchema<Shape>, errors, context.fieldPath);

        // Inherited chain methods (`.equalTo`, `.notEqualTo`, `.rule`,
        // `.custom`, etc.) push entries onto the FieldValidator base's
        // `validationRules` / `deferredNamedRules` / `customValidator`
        // slots. The standard executeValidation runs them — but because
        // we override that for the schema field-walk, we have to invoke
        // the equivalent here against the validated payload so those
        // methods aren't silently no-ops on a schema chain.
        if (this.validationRules.length > 0 || this.deferredNamedRules.length > 0)
        {
            const namedEntries = await this.materialiseNamedRules(resolveNamedRule);
            const allEntries = [...this.validationRules, ...namedEntries];
            const runner = new RuleRunner();
            await runner.run(allEntries, validated as InferSchema<Shape>, context, errors);
        }

        if (this.customValidator !== null && !errors.has(context.fieldPath))
        {
            const customResult = await Promise.resolve(this.customValidator(validated));

            if (customResult !== true)
            {
                const overrideKey = `${context.fieldPath}.custom`;
                const fromUserland = findCustomMessage(overrideKey, context.customMessages);
                const template = fromUserland ?? customResult;
                errors.add(context.fieldPath, formatMessage(template, { attribute: context.attributeName }));
            }
        }

        if (errors.count() > errorsBeforeFieldWalk)
        {
            return { kind: "error" };
        }

        return { kind: "value", value: validated as InferSchema<Shape> };
    }

    /**
     * Evaluate every registered refinement against the typed validated
     * payload. Failures are collected at the supplied (or empty) field
     * path — when this schema is mounted inside another, the supplied
     * `field` is prefixed with the mount path so the error lands at
     * the right absolute location. Refinements never short-circuit
     * one another — every predicate runs so the user sees all
     * cross-field errors at once.
     *
     * A predicate that throws synchronously (or returns a rejected
     * Promise) is treated the same as `return false`: the refinement
     * is recorded as failed at the configured path with the
     * configured message, and the next refinement still runs. We
     * deliberately don't let the underlying throw escape — userland
     * predicates are arbitrary callbacks, and an unguarded
     * `throw new TypeError(...)` from inside a refinement used to
     * propagate as an unhandled rejection through `runRefinements`,
     * crash the validation pipeline, and surface as a 500 instead of
     * a 422 with the configured field error. The underlying error is
     * intentionally swallowed (not exposed in the response body) to
     * avoid leaking internal stack details on a public API.
     */
    private async runRefinements(data: InferSchema<Shape>, errors: ErrorBag, mountPath: string): Promise<void>
    {
        for (const refinement of this.refinements)
        {
            let passed: boolean;

            try
            {
                passed = await Promise.resolve(refinement.predicate(data));
            }
            catch
            {
                passed = false;
            }

            if (passed)
            {
                continue;
            }

            const fieldKey = refinement.failure.field ?? "";
            const fullPath = mountPath === ""
                ? fieldKey
                : (fieldKey === "" ? mountPath : `${mountPath}.${fieldKey}`);
            errors.add(fullPath, refinement.failure.message);
        }
    }

    /**
     * Prefix every key in a flat `<fieldPath>.<rule>` map with the
     * current mount path. When the schema is mounted at the root
     * (mountPath is the empty string), the map is returned as-is.
     */
    /**
     * The default message for a schema the input must carry and does not
     * carry: the whole payload, at the top level, or a nested schema's
     * field by its name.
     */
    private requiredMessageFor(context: ValidationContext): string
    {
        return context.fieldPath === "" ? SchemaValidator.MISSING_PAYLOAD_MESSAGE : FieldValidator.REQUIRED_MESSAGE;
    }

    private prefixOwnKeys(map: Readonly<Record<string, string>>, prefix: string): Record<string, string>
    {
        if (prefix === "")
        {
            return { ...map };
        }

        const out: Record<string, string> = {};

        for (const [key, value] of Object.entries(map))
        {
            out[`${prefix}.${key}`] = value;
        }

        return out;
    }
}
