import { ValidationException } from "@voltis/modules/Http/Exceptions/ValidationException";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import type { NamedRuleResolver } from "@voltis/modules/Validation/FieldValidator";
import { ErrorBag } from "@voltis/modules/Validation/ErrorBag";
import { FieldValidator } from "@voltis/modules/Validation/FieldValidator";
import { resolveAttributeName } from "@voltis/modules/Validation/RuleRunner";
import type { SchemaRefinement } from "@voltis/modules/Validation/Refinement/SchemaRefinement";
import type { InferSchema } from "@voltis/modules/Validation/Types/InferSchema";
import { failure, success, type ValidationResult } from "@voltis/modules/Validation/ValidationResult";

/**
 * The shape map a `SchemaValidator` accepts: a record of field
 * validators keyed by output property name.
 */
export type SchemaShape = Record<string, FieldValidator<any, any, any>>;

/**
 * Composes a record of field validators into a single async schema.
 *
 * Three entry points:
 *  - `validate(data)` — throws `ValidationException` on failure.
 *  - `validateSafe(data)` — returns a discriminated `ValidationResult`.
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
 */
export class SchemaValidator<Shape extends SchemaShape>
{
    private readonly fields: Shape;
    private readonly customMessages: Readonly<Record<string, string>>;
    private readonly attributeOverrides: Readonly<Record<string, string>>;
    private readonly refinements: SchemaRefinement<InferSchema<Shape>>[];
    private schemaBailOnFirstField: boolean;

    public constructor(
        shape: Shape,
        customMessages: Readonly<Record<string, string>> = {},
        attributeOverrides: Readonly<Record<string, string>> = {}
    )
    {
        this.fields = shape;
        this.customMessages = customMessages;
        this.attributeOverrides = attributeOverrides;
        this.refinements = [];
        this.schemaBailOnFirstField = false;
    }

    /**
     * The shape map this schema was constructed with. Exposed so
     * `RequestValidation` can inspect or rewrap if needed without
     * rebuilding the field tree.
     */
    public get shape(): Shape
    {
        return this.fields;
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
     * success.
     */
    public async validate(data: unknown): Promise<InferSchema<Shape>>
    {
        const result = await this.validateSafe(data);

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
    public async validateSafe(data: unknown): Promise<ValidationResult<InferSchema<Shape>>>
    {
        return await this.runWithMessages(data, this.customMessages, this.attributeOverrides, null);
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
    ): Promise<ValidationResult<InferSchema<Shape>>>
    {
        const errors = new ErrorBag();

        if (typeof data !== "object" || data === null || Array.isArray(data))
        {
            errors.add("", "Expected an object payload.");
            return failure(errors);
        }

        const inputObject = data as Record<string, unknown>;
        const validated: Record<string, unknown> = {};
        let anyFieldFailed = false;

        for (const fieldName of Object.keys(this.fields))
        {
            const field = this.fields[fieldName]!;
            const rawValue = inputObject[fieldName];
            const attributeName = resolveAttributeName(fieldName, attributeOverrides);
            const context: ValidationContext = {
                fieldPath: fieldName,
                rootData: data,
                attributeName: attributeName,
                attributeOverrides: attributeOverrides,
                customMessages: customMessages,
            };

            const outcome = await field.runValidation(rawValue, context, errors, resolveNamedRule);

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
                    return failure(errors);
                }
            }
            // 'absent' — key omitted from output; not a failure.
        }

        if (anyFieldFailed || !errors.isEmpty())
        {
            return failure(errors);
        }

        await this.runRefinements(validated as InferSchema<Shape>, errors);

        if (errors.isEmpty())
        {
            return success(validated as InferSchema<Shape>);
        }

        return failure(errors);
    }

    /**
     * Evaluate every registered refinement against the typed validated
     * payload. Failures are collected at the supplied (or empty) field
     * path. Refinements never short-circuit one another — every
     * predicate runs so the user sees all cross-field errors at once.
     */
    private async runRefinements(data: InferSchema<Shape>, errors: ErrorBag): Promise<void>
    {
        for (const refinement of this.refinements)
        {
            const passed = await Promise.resolve(refinement.predicate(data));

            if (passed)
            {
                continue;
            }

            const fieldPath = refinement.failure.field ?? "";
            errors.add(fieldPath, refinement.failure.message);
        }
    }
}
