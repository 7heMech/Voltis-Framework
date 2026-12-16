import type { ErrorBag } from "#voltis/modules/Validation/ErrorBag";
import type { ValidationContext } from "#voltis/modules/Validation/Contracts/ValidationContext";
import type { ValidationRule } from "#voltis/modules/Validation/Contracts/ValidationRule";
import { type RuleEntry, RuleRunner, resolveAttributeName } from "#voltis/modules/Validation/RuleRunner";
import type { WhenEntry, WhenSpec } from "#voltis/modules/Validation/Conditional/FieldCondition";
import type { FieldReference } from "#voltis/modules/Validation/Refs/FieldReference";
import { walkPath } from "#voltis/modules/Validation/Helpers/resolveRefOrValue";
import { formatMessage } from "#voltis/modules/Validation/Helpers/messageFormatter";
import { findCustomMessage } from "#voltis/modules/Validation/Helpers/wildcardMatcher";
import {
    type DeepEqualOptions,
    DeepEqualToRule,
    EqualToRule,
    NotDeepEqualToRule,
    NotEqualToRule,
} from "#voltis/modules/Validation/Rules/ComparisonRules";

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
 * A value a field refuses before any rule reads it, found by
 * `findSizeViolation()` or `findContentViolation()`: the key a custom
 * message overrides it under, and the message used when no custom
 * message is set.
 */
export type FieldValueViolation = {
    readonly messageKey: string;
    readonly fallbackMessage: string;
};

/**
 * Abstract chainable base for every field validator (StringField,
 * NumberField, etc).
 *
 * The two boolean generics (`IsOptional`, `IsNullable`) are pure
 * type-level flags read by `InferSchema<Shape>` to decide whether a
 * field's key is optional in the inferred output and whether `null` is a
 * valid value. They never affect the runtime `Output` type — that stays
 * the field's "happy" shape (e.g. `string`, `number`, `Date`).
 *
 * Subclasses must implement `checkType(value)` — the type narrowing step
 * that runs before any rules — and a `cloneEmpty()` factory used when
 * `.when(...)` needs to apply a conditional callback to a fresh instance
 * that inherits the base presence/null/default state.
 */
export abstract class FieldValidator<Output, IsOptional extends boolean = false, IsNullable extends boolean = false>
{
    // Type-only phantom markers used by `InferSchema` to extract the
    // Output / IsOptional / IsNullable generics from a concrete field
    // instance. The `declare` modifier ensures no JS is emitted for these
    // names — they exist purely at the type level.
    public declare readonly voltisOutputType: Output;
    public declare readonly voltisIsOptional: IsOptional;
    public declare readonly voltisIsNullable: IsNullable;

    /** The default message for a field the input must carry and does not. */
    protected static readonly REQUIRED_MESSAGE: string = "The :attribute field is required.";

    /** The default message for a `null` a field that may be left out does not accept. */
    protected static readonly NULL_MESSAGE: string = "This :attribute must not be null.";

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- stored with `any` input so a subclass such as `StringField` stays assignable to a schema shape's field slot; `pushRule()` keeps its parameter typed.
    protected validationRules: RuleEntry<any>[] = [];
    protected optionalField: boolean = false;
    protected nullableField: boolean = false;
    protected hasDefaultValue: boolean = false;
    protected defaultValue: Output | undefined = undefined;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above; `custom()` keeps its parameter typed.
    protected customValidator: ((value: any) => true | string | Promise<true | string>) | null = null;
    protected bailModeActive: boolean = false;
    protected whenEntries: WhenEntry[] = [];
    protected deferredNamedRules: Array<{ name: string; parameters: Record<string, unknown> }> = [];

    /**
     * Subclasses implement this to verify that `value` is the correct
     * runtime shape (e.g. typeof === "string"). Return `null` to allow
     * rules to run, or a failure message to short-circuit with a type
     * error.
     */
    protected abstract checkType(value: unknown): string | null;

    /**
     * Runs after `checkType()` passes and before any rule, so a value
     * too large to be worth checking is refused with one error before
     * a rule reads it. Return the violation, or `null` when the value
     * is within the field's limits. Fields with no size limit keep this
     * default, which finds none.
     */
    protected findSizeViolation(_value: Output): FieldValueViolation | null
    {
        return null;
    }

    /**
     * Runs after `findSizeViolation()` passes and before any rule, so a
     * value holding something the field never accepts, such as a NUL
     * character in text, is refused with one error before a rule reads
     * it. The size check runs first, so this check reads a value of a
     * bounded size. Return the violation, or `null` when the value holds
     * nothing the field refuses. Fields with no such check keep this
     * default, which finds none.
     */
    protected findContentViolation(_value: Output): FieldValueViolation | null
    {
        return null;
    }

    /**
     * Construct a fresh, empty subclass instance with no chain state.
     * Used by `.when(...)` to apply conditional callbacks without
     * mutating the original field. Subclasses must override to return
     * their own type.
     */
    protected abstract cloneEmpty(): FieldValidator<Output, IsOptional, IsNullable>;

    /**
     * Push a rule onto this field's pipeline. Called by subclass chain
     * methods (`.min`, `.max`, etc). Stamps the current bail-mode state
     * onto the entry so positional `.bail()` works.
     */
    protected pushRule(rule: ValidationRule<Output>): void
    {
        this.validationRules.push({
            rule: rule,
            customMessage: null,
            bailOnFailure: this.bailModeActive,
        });
    }

    /**
     * Coherent presence-state mutators. Every subclass's `.required()`,
     * `.optional()`, and `.default()` chain method routes through these
     * so the three flags (`optionalField`, `hasDefaultValue`,
     * `defaultValue`) always move together.
     *
     * Without this, `.default(x).required()` would type-promise
     * "user must provide" while runtime silently fell back to the
     * default. The latest-call-wins convention enforced here keeps
     * type and runtime behaviour aligned for every order:
     *
     *   .required()                  → required, no default
     *   .optional()                  → optional, no default
     *   .default(x)                  → required, default = x
     *   .default(x).required()       → required, no default
     *   .default(x).optional()       → optional, no default
     *   .required().default(x)       → required, default = x
     *   .optional().default(x)       → required, default = x
     *
     * `nullable()` is deliberately not in this set — it's orthogonal
     * to presence/default and just toggles whether `null` is accepted.
     */
    protected markRequired(): void
    {
        this.optionalField = false;
        this.hasDefaultValue = false;
        this.defaultValue = undefined;
    }

    protected markOptional(): void
    {
        this.optionalField = true;
        this.hasDefaultValue = false;
        this.defaultValue = undefined;
    }

    protected markDefault(value: Output): void
    {
        this.optionalField = false;
        this.hasDefaultValue = true;
        this.defaultValue = value;
    }

    /**
     * Convenience for `.optional().nullable()` — the key may be
     * absent AND the value may be `null`. Inferred type for the
     * field's key becomes `key?: Output | null`, which is
     * structurally equivalent to `Output | null | undefined`.
     *
     * Routes through `markOptional()` so the presence-state triple
     * stays coherent (any prior `.default()` is cleared), then
     * lifts the nullable flag.
     */
    protected markNullish(): void
    {
        this.markOptional();
        this.nullableField = true;
    }

    /**
     * Override the failure message of the most-recently-pushed rule.
     * Must be called immediately after the rule's chain method.
     */
    public message(text: string): this
    {
        const lastIndex = this.validationRules.length - 1;

        if (lastIndex < 0)
        {
            throw new Error("`.message(text)` was called before any rule was added to the chain.");
        }

        this.validationRules[lastIndex] = {
            ...this.validationRules[lastIndex]!,
            customMessage: text,
        };

        return this;
    }

    /**
     * Activate bail mode for every rule pushed AFTER this call. Rules
     * already in the chain are unaffected.
     */
    public bail(): this
    {
        this.bailModeActive = true;
        return this;
    }

    /**
     * Conditionally adjust this field at validation time based on
     * another field's value. The `then`/`otherwise` callbacks receive a
     * clone of this field and return the modified version that
     * actually runs.
     */
    public when<DependencyValue = unknown>(
        dependencyPath: string,
        spec: WhenSpec<this, DependencyValue>
    ): this
    {
        this.whenEntries.push({
            dependencyPath: dependencyPath,
            spec: spec as unknown as WhenSpec<unknown, unknown>,
        });
        return this;
    }

    /**
     * Reference a named rule registered with the framework's
     * `RuleRegistry`. The actual rule instance is resolved via DI at
     * validation time so it can constructor-inject framework services.
     */
    public rule(name: string, parameters: Record<string, unknown> = {}): this
    {
        this.deferredNamedRules.push({ name: name, parameters: parameters });
        return this;
    }

    /**
     * Equal-to comparison. Accepts either a literal value or a
     * `FieldReference` (from `v.ref(...)`).
     */
    public equalTo(comparand: Output | FieldReference<Output>): this
    {
        this.pushRule(new EqualToRule<Output>(comparand) as unknown as ValidationRule<Output>);
        return this;
    }

    /**
     * Not-equal-to comparison. Accepts either a literal value or a
     * `FieldReference` (from `v.ref(...)`).
     */
    public notEqualTo(comparand: Output | FieldReference<Output>): this
    {
        this.pushRule(new NotEqualToRule<Output>(comparand) as unknown as ValidationRule<Output>);
        return this;
    }

    /**
     * Structural deep-equality comparison. Accepts either a literal
     * value or a `FieldReference` (from `v.ref(...)`).
     *
     * The comparison handles plain objects, arrays, `Date`, `Map`,
     * `Set`, `RegExp`, typed arrays, cycles, and arbitrary nesting
     * natively.
     *
     * `options.strict` (default `false`) toggles strict-equality
     * semantics — see `DeepEqualOptions` for the precise difference.
     * Use the default for "did the user change anything?" style
     * comparisons; opt into strict mode when `undefined` keys and
     * class-vs-literal distinctions matter to the contract.
     */
    public deepEquals(
        comparand: Output | FieldReference<Output>,
        options: DeepEqualOptions = {}
    ): this
    {
        this.pushRule(new DeepEqualToRule<Output>(comparand, options) as unknown as ValidationRule<Output>);
        return this;
    }

    /**
     * Inverse of `.deepEquals(...)`. Passes when the value is NOT
     * structurally equal to the comparand.
     */
    public notDeepEquals(
        comparand: Output | FieldReference<Output>,
        options: DeepEqualOptions = {}
    ): this
    {
        this.pushRule(new NotDeepEqualToRule<Output>(comparand, options) as unknown as ValidationRule<Output>);
        return this;
    }

    /**
     * Inline custom check against the parsed value. Return `true` to
     * pass, or a string message to fail. Async predicates are
     * supported.
     */
    public custom(validator: (value: Output) => true | string | Promise<true | string>): this
    {
        this.customValidator = validator;
        return this;
    }

    /**
     * Run the entire pipeline (when-evaluation → presence/null
     * handling → type check → rules → custom validator → named rules)
     * against a raw value. Internal — call sites are `SchemaValidator`
     * and the top-level helpers.
     *
     * `resolveNamedRule` is supplied by the schema and bridges the
     * RuleRegistry + ServiceContainer so this class doesn't need to
     * know about either.
     */
    public async runValidation(
        rawValue: unknown,
        context: ValidationContext,
        errors: ErrorBag,
        resolveNamedRule: NamedRuleResolver | null
    ): Promise<FieldValidationOutcome<Output>>
    {
        const activeField = await this.applyWhenConditions(context);
        return await activeField.executeValidation(rawValue, context, errors, resolveNamedRule);
    }

    /**
     * Walk the registered `.when(...)` entries. Each entry resolves its
     * dependency value from the root data, decides which branch
     * applies, and replaces `this` with a clone modified by the chosen
     * callback. Successive `.when(...)` calls compose left-to-right.
     *
     * Protected so subclasses (`ArrayField` in particular) can call it
     * before doing their own per-item or per-shape execution.
     */
    protected async applyWhenConditions(context: ValidationContext): Promise<FieldValidator<Output, IsOptional, IsNullable>>
    {
        if (this.whenEntries.length === 0)
        {
            return this;
        }

        let currentField: FieldValidator<Output, IsOptional, IsNullable> = this;

        for (const entry of this.whenEntries)
        {
            const dependencyValue = walkPath(context.rootData, entry.dependencyPath);
            const matched = this.matchesWhenSpec(dependencyValue, entry.spec.is);
            const branch = matched ? entry.spec.then : (entry.spec.otherwise ?? identity);

            const seed = currentField.cloneEmpty();
            currentField.copyBaseStateInto(seed);
            currentField = branch(seed as never) as FieldValidator<Output, IsOptional, IsNullable>;
        }

        return currentField;
    }

    private matchesWhenSpec(dependencyValue: unknown, is: unknown): boolean
    {
        if (typeof is === "function")
        {
            return (is as (value: unknown) => boolean)(dependencyValue) === true;
        }

        return dependencyValue === is;
    }

    /**
     * Copy presence/null/default/bail/rules state from the source field
     * onto a fresh clone. Used by `applyWhenConditions` so the seed
     * passed to `.then(field)` carries everything the original field
     * already had — userland can then add or override.
     */
    protected copyBaseStateInto(target: FieldValidator<Output, IsOptional, IsNullable>): void
    {
        target.optionalField = this.optionalField;
        target.nullableField = this.nullableField;
        target.hasDefaultValue = this.hasDefaultValue;
        target.defaultValue = this.defaultValue;
        target.customValidator = this.customValidator;
        target.bailModeActive = this.bailModeActive;
        target.validationRules = [...this.validationRules];
        target.deferredNamedRules = [...this.deferredNamedRules];
        // whenEntries deliberately NOT copied — they've already been
        // applied by the time we clone, and re-applying would loop.
    }

    /**
     * The standard single-value validation pipeline. Subclasses with
     * structural payloads (arrays, nested schemas) may override this
     * to plug in per-item or per-shape execution while still
     * benefiting from the shared presence/null/type/rule machinery.
     */
    protected async executeValidation(
        rawValue: unknown,
        context: ValidationContext,
        errors: ErrorBag,
        resolveNamedRule: NamedRuleResolver | null
    ): Promise<FieldValidationOutcome<Output>>
    {
        let value: unknown = rawValue;

        if (value === null)
        {
            if (this.nullableField)
            {
                return { kind: "null" };
            }

            // `.optional()` and `.nullable()` are orthogonal — see the
            // contract in `docs/validation/schemas-and-fields.md`.
            // `.optional()` is about KEY PRESENCE (whether the input
            // may omit the field), not about VALUE NULLABILITY. An
            // explicit `null` on a `.optional()` (not `.nullable()`)
            // field is a real value choice by the caller and must
            // produce a rejection, not be silently coerced to absent.
            //
            // Treating null as absent here was a real bug: PATCH-style
            // APIs that use null to mean "clear this value" were
            // silently dropping the intent from the validated payload.
            // The fix is the simplest one — null is null, only
            // `.nullable()` accepts it.
            //
            // The matching top-level-schema behaviour ("a null POST
            // body is the same as no body for `v.schema().optional()`")
            // is preserved by `SchemaValidator.runWithMessages`, which
            // coerces `null` to `undefined` at the public entry point
            // before this method ever sees it. That conflation belongs
            // at the request boundary, not on every nested field.
            //
            // Which words the rejection uses depends on whether the
            // field must be sent: see resolveNullRejectionMessage().
            errors.add(context.fieldPath, this.resolveNullRejectionMessage(context, FieldValidator.REQUIRED_MESSAGE));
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
                errors.add(context.fieldPath, this.resolveBuiltInMessage(context, "required", FieldValidator.REQUIRED_MESSAGE));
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
        const sizeViolation = this.findSizeViolation(typedValue);

        if (sizeViolation !== null)
        {
            errors.add(context.fieldPath, this.resolveBuiltInMessage(context, sizeViolation.messageKey, sizeViolation.fallbackMessage));
            return { kind: "error" };
        }

        const contentViolation = this.findContentViolation(typedValue);

        if (contentViolation !== null)
        {
            errors.add(context.fieldPath, this.resolveBuiltInMessage(context, contentViolation.messageKey, contentViolation.fallbackMessage));
            return { kind: "error" };
        }

        const errorsBeforeRules = errors.has(context.fieldPath);

        const namedEntries = await this.materialiseNamedRules(resolveNamedRule);
        const allEntries = [...this.validationRules, ...namedEntries];

        const runner = new RuleRunner();
        await runner.run<Output>(allEntries, typedValue, context, errors);

        if (this.customValidator !== null && !errors.has(context.fieldPath))
        {
            const customResult = await Promise.resolve(this.customValidator(typedValue));

            if (customResult !== true)
            {
                const overrideKey = `${context.fieldPath}.custom`;
                const fromUserland = findCustomMessage(overrideKey, context.customMessages);
                const template = fromUserland ?? customResult;
                errors.add(context.fieldPath, formatMessage(template, { attribute: context.attributeName }));
            }
        }

        if (!errorsBeforeRules && errors.has(context.fieldPath))
        {
            return { kind: "error" };
        }

        return { kind: "value", value: typedValue };
    }

    /**
     * Resolve every deferred `.rule(name, params)` entry through the
     * supplied `NamedRuleResolver`. The resolver bridges the
     * `RuleRegistry` and the `ServiceContainer` so the rule instance
     * has its DI dependencies satisfied.
     */
    protected async materialiseNamedRules(resolveNamedRule: NamedRuleResolver | null): Promise<RuleEntry<Output>[]>
    {
        if (this.deferredNamedRules.length === 0)
        {
            return [];
        }

        if (resolveNamedRule === null)
        {
            throw new Error(
                "Named rules used (`.rule(...)`) but no rule resolver was supplied. " +
                "This usually means the schema is being run outside the framework's DI context."
            );
        }

        const entries: RuleEntry<Output>[] = [];

        for (const deferred of this.deferredNamedRules)
        {
            const rule = await resolveNamedRule(deferred.name, deferred.parameters);
            entries.push({
                rule: rule as ValidationRule<Output>,
                customMessage: null,
                bailOnFailure: this.bailModeActive,
            });
        }

        return entries;
    }

    /**
     * Whether this field's KEY is optional in the inferred output type.
     * Read by `SchemaValidator` purely for runtime presence handling.
     * The type-level signal flows through the `IsOptional` generic.
     *
     * Returns as a type predicate (`this is FieldValidator<Output,
     * true, IsNullable>`) — mirrors `isNullable()` so callers can
     * narrow a field to its optional variant after a runtime check.
     * `ArrayField` uses this to assert the invariant before pushing a
     * positional `undefined` slot for an absent inner-item outcome.
     */
    public isOptional(): this is FieldValidator<Output, true, IsNullable>
    {
        return this.optionalField;
    }

    /**
     * Whether `null` is an accepted value for this field.
     *
     * Returns as a type predicate (`this is FieldValidator<Output,
     * IsOptional, true>`) so a positive result narrows the field
     * instance to the nullable variant at the type level. This is the
     * mechanism that ties the runtime `nullableField` flag to the
     * type-level `IsNullable` generic — code that depends on a field
     * being nullable for type-safety (e.g. `ArrayField` pushing a
     * `null` slot into its result array) can guard on `isNullable()`
     * and have TypeScript prove the cast is sound.
     *
     * The two states always move together by construction. Two
     * chain methods set `nullableField`: `.nullable()` (lifts
     * `IsNullable` to `true` while preserving `IsOptional`) and
     * `.nullish()` (lifts both `IsOptional` and `IsNullable` to
     * `true` via `markNullish()`). Both promote the returned type
     * in lockstep with the runtime flag, so the type predicate is
     * sound regardless of which setter was used.
     */
    public isNullable(): this is FieldValidator<Output, IsOptional, true>
    {
        return this.nullableField;
    }

    /**
     * Resolve the message used for built-in field-level errors
     * (presence, null rejection, type check). Userland can override
     * these via the RequestValidation `messages()` map using the
     * convention `<fieldPath>.required`, `<fieldPath>.null`,
     * `<fieldPath>.type` — mirroring the `<fieldPath>.<ruleName>`
     * convention used by the RuleRunner for rule failures. Built-in
     * messages also support `:attribute` substitution.
     */
    protected resolveBuiltInMessage(context: ValidationContext, messageKey: string, fallback: string): string
    {
        const overrideKey = `${context.fieldPath}.${messageKey}`;
        const fromUserland = findCustomMessage(overrideKey, context.customMessages);
        const template = fromUserland ?? fallback;
        return formatMessage(template, { attribute: context.attributeName });
    }

    /**
     * The message for a `null` this field does not accept. The error is
     * a null rejection either way; what changes is how it is worded.
     *
     * A field the input must carry, one neither `.optional()` nor given
     * a `.default()`, is told it is required, as it is when its key is
     * missing. A form sends a field left empty as an empty string, which
     * an input transform such as `ConvertEmptyStringsToNull` turns into
     * `null`, and to the person filling in the form that is a required
     * field not filled in. The app's own `<fieldPath>.null` message is
     * used first, then its `<fieldPath>.required` message, then
     * `requiredFallback`, so an app writes one message for both.
     *
     * A field that may be left out is told that `null` is not accepted,
     * with the app's `<fieldPath>.null` message or the default: the
     * caller sent a value the field refuses, as an API that sends `null`
     * to clear a value does, and calling the field required would be
     * untrue.
     */
    protected resolveNullRejectionMessage(context: ValidationContext, requiredFallback: string): string
    {
        const mustBeSent = this.optionalField === false && this.hasDefaultValue === false;

        if (mustBeSent === false)
        {
            return this.resolveBuiltInMessage(context, "null", FieldValidator.NULL_MESSAGE);
        }

        const template = findCustomMessage(`${context.fieldPath}.null`, context.customMessages)
            ?? findCustomMessage(`${context.fieldPath}.required`, context.customMessages)
            ?? requiredFallback;

        return formatMessage(template, { attribute: context.attributeName });
    }
}

/**
 * Bridges a `.rule(name, params)` chain entry to a constructed,
 * configured `ValidationRule` instance. The schema supplies this to the
 * field validator at runtime; the field doesn't directly know about the
 * `RuleRegistry` or the `ServiceContainer`.
 */
export type NamedRuleResolver = (
    name: string,
    parameters: Record<string, unknown>
) => Promise<ValidationRule<unknown>>;

function identity<FieldType>(field: FieldType): FieldType
{
    return field;
}

// Re-export so subclasses (StringField etc.) and external code can use
// these without importing the runner module directly.
export { resolveAttributeName };
