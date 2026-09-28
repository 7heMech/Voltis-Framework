import type { ErrorBag } from "@voltis/modules/Validation/ErrorBag";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import {
    type FieldValidationOutcome,
    FieldValidator,
    type NamedRuleResolver,
    resolveAttributeName,
} from "@voltis/modules/Validation/FieldValidator";
import type { InferFieldOutput } from "@voltis/modules/Validation/Types/InferSchema";
import { getGlobalMaxArrayItems } from "@voltis/modules/Validation/Internal/GlobalValidationConfigAccessor";
import { RuleRunner, type RuleEntry } from "@voltis/modules/Validation/RuleRunner";
import {
    BetweenLengthArrayRule,
    MaxLengthArrayRule,
    MinLengthArrayRule,
    SizeArrayRule,
    UniqueItemsRule,
} from "@voltis/modules/Validation/Rules/ArrayRules";

/**
 * Chainable array field validator. Each item is validated against the
 * supplied inner field validator; errors emit at indexed paths
 * (`tags.0.name`, `tags.1.name`, ...). Custom-message lookups can match
 * those concrete paths via wildcard patterns (`tags.*.name.required`)
 * — that resolution is handled by `findCustomMessage` in the
 * `RuleRunner`.
 *
 * Array-level rules (`.min/.max/.between/.size/.unique`) run AFTER
 * per-item validation completes. The inner item failures and the
 * array-level failures land in the same ErrorBag at their respective
 * paths.
 */
export class ArrayField<
    Item extends FieldValidator<unknown, boolean, boolean>,
    IsOptional extends boolean = false,
    IsNullable extends boolean = false
> extends FieldValidator<Array<InferFieldOutput<Item>>, IsOptional, IsNullable>
{
    private readonly itemValidator: Item;

    /**
     * The highest explicit upper-length bound declared by a chain
     * method on this field — `null` if none has been set. Updated by
     * `.max(n)`, `.between(_, n)`, and `.size(n)` (last call wins so
     * the semantics match the existing rule-stack convention).
     *
     * Read by the iteration cap to decide whether to lift the
     * framework-level default `validation.maxArrayItems` for this
     * specific field. The cap is lifted upward but never lowered:
     * if the schema author has explicitly said "this endpoint
     * accepts up to N items", they've taken ownership of bounding
     * the array and the framework cap steps aside. If the author's
     * declared maximum is lower than the framework cap, the
     * framework cap continues to apply as a safety floor — the
     * normal `.max(n)` rule will fail the request inside that
     * window without changing the cap-exceeded error wording.
     */
    private explicitMaxLength: number | null = null;

    /**
     * The smallest upper-length bound declared by `.max(n)`,
     * `.between(_, n)` or `.size(n)` — `null` if none has been set.
     * An array longer than it is refused with this field's length
     * rules before any item is validated: an item can be costly to
     * check (a database rule runs a query each), and the bound refuses
     * the array whatever its items hold.
     */
    private declaredUpperBound: number | null = null;

    public constructor(itemValidator: Item)
    {
        super();
        this.itemValidator = itemValidator;
    }

    /**
     * The item validator this array was constructed with — the
     * `ArrayField` counterpart of `SchemaValidator.shape`, so schema
     * introspection (e.g. the HTTP layer's schema-guided form coercion)
     * can walk into array items without reaching for internals.
     */
    public get item(): Item
    {
        return this.itemValidator;
    }

    public required(): ArrayField<Item, false, IsNullable>
    {
        this.markRequired();
        return this as unknown as ArrayField<Item, false, IsNullable>;
    }

    public optional(): ArrayField<Item, true, IsNullable>
    {
        this.markOptional();
        return this as unknown as ArrayField<Item, true, IsNullable>;
    }

    public nullable(): ArrayField<Item, IsOptional, true>
    {
        this.nullableField = true;
        return this as unknown as ArrayField<Item, IsOptional, true>;
    }

    public nullish(): ArrayField<Item, true, true>
    {
        this.markNullish();
        return this as unknown as ArrayField<Item, true, true>;
    }

    public default(value: Array<InferFieldOutput<Item>>): ArrayField<Item, false, IsNullable>
    {
        this.markDefault(value);
        return this as unknown as ArrayField<Item, false, IsNullable>;
    }

    public min(minimum: number): this
    {
        this.pushRule(new MinLengthArrayRule(minimum) as never);
        return this;
    }

    public max(maximum: number): this
    {
        const rule = new MaxLengthArrayRule(maximum);

        this.explicitMaxLength = maximum;
        this.declareUpperBound(maximum);
        this.pushRule(rule as never);
        return this;
    }

    public between(low: number, high: number): this
    {
        // Built first: an inverted range throws here, before the field
        // records a bound no rule would enforce.
        const rule = new BetweenLengthArrayRule(low, high);

        this.explicitMaxLength = high;
        this.declareUpperBound(high);
        this.pushRule(rule as never);
        return this;
    }

    public size(exact: number): this
    {
        const rule = new SizeArrayRule(exact);

        this.explicitMaxLength = exact;
        this.declareUpperBound(exact);
        this.pushRule(rule as never);
        return this;
    }

    /**
     * Reject the array when it contains duplicates.
     *
     * Three call shapes, dispatched on the argument:
     *
     * - **`.unique()`** — deep structural equality. Items are compared
     *   by their canonical structural shape, so `{ id: 1 }` and
     *   `{ id: 1 }` collide as duplicates even though they are
     *   distinct object instances. This is the correct default for the
     *   common case (arrays of JSON-shaped objects) and runs in O(n)
     *   via a hashing helper.
     * - **`.unique(item => item.id)`** — project each item through
     *   the selector and deep-dedup on the projection. Use this when
     *   uniqueness is determined by a single field (the typical
     *   "unique by id" pattern). Still O(n).
     * - **`.unique({ compare })`** — fully custom pairwise
     *   comparator. Use for cases that can't be expressed as a
     *   projection, e.g. case-insensitive string equality, tolerance-
     *   based numeric equality, locale-aware comparison. Runs in
     *   O(n²) by necessity.
     *
     * Use `.uniqueByReference(...)` for the legacy "two distinct
     * object instances are different even if their content is equal"
     * semantic.
     */
    public unique(): this;
    public unique(selector: (item: InferFieldOutput<Item>) => unknown): this;
    public unique(options: { compare: (a: InferFieldOutput<Item>, b: InferFieldOutput<Item>) => boolean }): this;
    public unique(
        argument?:
            | ((item: InferFieldOutput<Item>) => unknown)
            | { compare: (a: InferFieldOutput<Item>, b: InferFieldOutput<Item>) => boolean }
    ): this
    {
        if (typeof argument === "function")
        {
            this.pushRule(new UniqueItemsRule({ kind: "deep", selector: argument as never }) as never);
            return this;
        }

        if (argument !== undefined && typeof argument === "object" && argument !== null && "compare" in argument)
        {
            this.pushRule(new UniqueItemsRule({ kind: "compare", compare: argument.compare as never }) as never);
            return this;
        }

        this.pushRule(new UniqueItemsRule({ kind: "deep", selector: null }) as never);
        return this;
    }

    /**
     * Reject the array when it contains duplicates by **reference
     * equality** (`SameValueZero` — what `Set` uses).
     *
     * For primitives this is identical to `.unique()` — both produce
     * the same result via a `Set`. The distinction matters for
     * objects: this method treats two distinct object instances with
     * identical content as DIFFERENT, where `.unique()` treats them
     * as duplicates. Use this when uniqueness is genuinely defined by
     * instance identity (e.g. arrays of DOM nodes, framework-owned
     * service instances) — it's not the right choice for arrays of
     * plain JSON objects.
     *
     * Accepts the same optional selector form as `.unique(...)`.
     */
    public uniqueByReference(): this;
    public uniqueByReference(selector: (item: InferFieldOutput<Item>) => unknown): this;
    public uniqueByReference(selector?: (item: InferFieldOutput<Item>) => unknown): this
    {
        const resolvedSelector = selector !== undefined ? (selector as never) : null;
        this.pushRule(new UniqueItemsRule({ kind: "reference", selector: resolvedSelector }) as never);
        return this;
    }

    /**
     * Override `executeValidation` to inject per-item validation
     * between the type check and the array-level rule run. Each item's
     * context inherits the parent's overrides but with `fieldPath`
     * extended (`tags` → `tags.0`) and `attributeName` re-resolved so
     * custom messages targeted at specific indices work.
     */
    protected override async executeValidation(
        rawValue: unknown,
        context: ValidationContext,
        errors: ErrorBag,
        resolveNamedRule: NamedRuleResolver | null
    ): Promise<FieldValidationOutcome<Array<InferFieldOutput<Item>>>>
    {
        if (rawValue === null || rawValue === undefined)
        {
            return await super.executeValidation(rawValue, context, errors, resolveNamedRule);
        }

        if (!Array.isArray(rawValue))
        {
            errors.add(context.fieldPath, this.resolveBuiltInMessage(context, "type", "The :attribute field must be an array."));
            return { kind: "error" };
        }

        // Resource-safety guard: refuse to iterate before the framework-level
        // cap. This cap runs BEFORE the loop and applies even to optional
        // `v.array(...)` fields with no explicit upper bound; a declared
        // bound is checked next, before the loop as well.
        //
        // The cap is lifted (but never lowered) by an explicit declared
        // maximum: a route that legitimately needs to accept up to 5 000
        // items can chain `.max(5_000)` and the iteration cap rises to
        // match. The schema author has taken ownership of bounding the
        // array, so the framework default steps aside. A `.max(50)` on a
        // 1 000-cap default does NOT lower the cap — the existing `.max`
        // rule will reject inside that window without changing the
        // cap-exceeded error wording.
        const frameworkCap = getGlobalMaxArrayItems();
        const effectiveCap = this.explicitMaxLength === null
            ? frameworkCap
            : Math.max(frameworkCap, this.explicitMaxLength);

        if (rawValue.length > effectiveCap)
        {
            const overLimitFallback = `The :attribute field cannot contain more than ${effectiveCap} items.`;
            errors.add(context.fieldPath, this.resolveBuiltInMessage(context, "maxArrayItems", overLimitFallback));
            return { kind: "error" };
        }

        // An array longer than its declared bound is refused by the
        // length rules alone, with their own messages and overrides,
        // before any item is validated — the bound refuses it whatever
        // its items hold, so their checks (a query each, for a database
        // rule) would be paid for nothing. The length rules read only
        // `.length`, so the unvalidated items are safe to hand them.
        if (this.declaredUpperBound !== null && rawValue.length > this.declaredUpperBound)
        {
            await new RuleRunner().run(this.lengthRuleEntries(), rawValue as Array<InferFieldOutput<Item>>, context, errors);
            return { kind: "error" };
        }

        const validatedItems: Array<InferFieldOutput<Item>> = [];
        let anyItemFailed = false;

        for (let index = 0; index < rawValue.length; index++)
        {
            const itemRaw = rawValue[index];
            const itemPath = `${context.fieldPath}.${index}`;
            const itemContext: ValidationContext = {
                ...context,
                fieldPath: itemPath,
                attributeName: resolveAttributeName(itemPath, context.attributeOverrides),
            };

            const outcome = await this.itemValidator.runValidation(itemRaw, itemContext, errors, resolveNamedRule);

            if (outcome.kind === "value")
            {
                validatedItems.push(outcome.value as InferFieldOutput<Item>);
            }
            else if (outcome.kind === "null")
            {
                this.pushNullItemSlot(validatedItems);
            }
            else if (outcome.kind === "absent")
            {
                this.pushAbsentItemSlot(validatedItems);
            }
            else if (outcome.kind === "error")
            {
                anyItemFailed = true;
            }
        }

        if (anyItemFailed)
        {
            return { kind: "error" };
        }

        // Run array-level rules (.min/.max/.between/.size/.unique,
        // plus any custom validator and named rules inherited via the
        // FieldValidator chain) over the validated items. Honour the
        // explicit `FieldValidationOutcome` returned by the base so
        // the detection of an array-level failure isn't coupled to
        // the implementation detail that every existing rule emits
        // via `errors.add(context.fieldPath, ...)`. A future rule
        // that reports a failure at a child path, or a custom
        // validator that surfaces failure exclusively through the
        // outcome, would still be detected correctly because the
        // contract — not a side-effect probe — is the source of
        // truth.
        const arrayLevelOutcome = await super.executeValidation(validatedItems, context, errors, resolveNamedRule);

        if (arrayLevelOutcome.kind === "error")
        {
            return { kind: "error" };
        }

        return { kind: "value", value: validatedItems };
    }

    /**
     * Push a `null` slot into the validated items array.
     *
     * The runtime branch in `executeValidation` only ever delegates
     * here when the inner validator yielded `{ kind: "null" }`, which
     * `FieldValidator.executeValidation` emits exclusively when its
     * own `nullableField` is `true`. The `isNullable()` type predicate
     * asserts that invariant AND narrows the inner validator to its
     * `FieldValidator<..., true>` variant — at which point the
     * FieldValidator contract guarantees the user lifted `IsNullable`
     * to `true` on `Item` via `.nullable()`, so
     * `InferFieldOutput<Item>` provably includes `null` and the
     * push cannot widen the array's element type.
     *
     * If the assertion ever fires it means a downstream subclass set
     * `nullableField` without going through `.nullable()` or
     * `.nullish()` — a broken FieldValidator invariant we fail loud
     * on rather than silently letting a `null` leak into a
     * non-nullable array.
     */
    private pushNullItemSlot(validatedItems: Array<InferFieldOutput<Item>>): void
    {
        if (!this.itemValidator.isNullable())
        {
            throw new Error(
                "ArrayField: inner item validator emitted a null outcome but is not marked nullable. " +
                "FieldValidator invariant violated — `kind:\"null\"` outcomes must only originate from a `.nullable()` or `.nullish()` field."
            );
        }

        validatedItems.push(null as InferFieldOutput<Item>);
    }

    /**
     * Push an `undefined` slot into the validated items array,
     * preserving positional correspondence between input and output.
     *
     * Why a positional push rather than skipping the slot: array
     * indices carry meaning. Errors emitted at `tags.2` refer to the
     * input's third item; skipping an absent slot would compress the
     * output so its index 2 referred to what was input's index 3, and
     * any caller iterating output-by-position against the original
     * input would silently misalign. Pushing `undefined` keeps the
     * two lists aligned.
     *
     * The runtime branch in `executeValidation` only ever delegates
     * here when the inner validator yielded `{ kind: "absent" }`,
     * which `FieldValidator.executeValidation` emits exclusively when
     * its own `optionalField` is `true` and no default is configured.
     * `isOptional()` asserts that invariant — if it ever fires, a
     * subclass set `optionalField` outside `.optional()` or
     * `.nullish()` (the two sanctioned setters, the latter routing
     * through `markOptional()`) and we'd rather fail loud than
     * silently widen the array.
     *
     * The cast is type-level only: `InferFieldOutput<Item>` doesn't
     * currently include `| undefined` for `.optional()` items
     * (`IsOptional` only affects object-key optionality in
     * `InferSchema`). Userland that consumes this output should
     * either guard with a runtime check or pin the array element
     * type explicitly — a wider rework of `InferFieldOutput` for the
     * array context is deferred.
     */
    private pushAbsentItemSlot(validatedItems: Array<InferFieldOutput<Item>>): void
    {
        if (!this.itemValidator.isOptional())
        {
            throw new Error(
                "ArrayField: inner item validator emitted an absent outcome but is not marked optional. " +
                "FieldValidator invariant violated — `kind:\"absent\"` outcomes must only originate from a `.optional()` or `.nullish()` field."
            );
        }

        validatedItems.push(undefined as InferFieldOutput<Item>);
    }

    protected override checkType(value: unknown): string | null
    {
        if (!Array.isArray(value))
        {
            return "The :attribute field must be an array.";
        }

        return null;
    }

    protected override cloneEmpty(): ArrayField<Item, IsOptional, IsNullable>
    {
        return new ArrayField<Item, IsOptional, IsNullable>(this.itemValidator);
    }

    /**
     * Carry `explicitMaxLength` and `declaredUpperBound` onto a
     * `.when(...)` clone so the iteration-cap and declared-bound
     * behaviour match the original field even after conditional
     * re-shaping. Without this override, `.when()` would silently drop
     * the lifted cap and a 5 000-item endpoint would regress to the
     * framework default the moment a `.when(...)` branch is taken — a
     * hidden footgun that surfaces only in production traffic.
     */
    protected override copyBaseStateInto(target: FieldValidator<Array<InferFieldOutput<Item>>, IsOptional, IsNullable>): void
    {
        super.copyBaseStateInto(target);

        if (target instanceof ArrayField)
        {
            target.explicitMaxLength = this.explicitMaxLength;
            target.declaredUpperBound = this.declaredUpperBound;
        }
    }

    /** Records an upper-length bound, keeping the smallest one declared. */
    private declareUpperBound(bound: number): void
    {
        this.declaredUpperBound = this.declaredUpperBound === null ? bound : Math.min(this.declaredUpperBound, bound);
    }

    /** This field's `.min()`, `.max()`, `.between()` and `.size()` entries, in chain order. */
    private lengthRuleEntries(): readonly RuleEntry<Array<InferFieldOutput<Item>>>[]
    {
        return this.validationRules.filter((entry) =>
            entry.rule instanceof MinLengthArrayRule
            || entry.rule instanceof MaxLengthArrayRule
            || entry.rule instanceof BetweenLengthArrayRule
            || entry.rule instanceof SizeArrayRule
        );
    }
}
