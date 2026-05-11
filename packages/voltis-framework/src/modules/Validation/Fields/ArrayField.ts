import type { ErrorBag } from "@voltis/modules/Validation/ErrorBag";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import {
    type FieldValidationOutcome,
    FieldValidator,
    type NamedRuleResolver,
    resolveAttributeName,
} from "@voltis/modules/Validation/FieldValidator";
import type { InferFieldOutput } from "@voltis/modules/Validation/Types/InferSchema";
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
    Item extends FieldValidator<any, any, any>,
    IsOptional extends boolean = false,
    IsNullable extends boolean = false
> extends FieldValidator<Array<InferFieldOutput<Item>>, IsOptional, IsNullable>
{
    private readonly itemValidator: Item;

    public constructor(itemValidator: Item)
    {
        super();
        this.itemValidator = itemValidator;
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
        this.pushRule(new MaxLengthArrayRule(maximum) as never);
        return this;
    }

    public between(low: number, high: number): this
    {
        this.pushRule(new BetweenLengthArrayRule(low, high) as never);
        return this;
    }

    public size(exact: number): this
    {
        this.pushRule(new SizeArrayRule(exact) as never);
        return this;
    }

    public unique(selector: ((item: InferFieldOutput<Item>) => unknown) | null = null): this
    {
        this.pushRule(new UniqueItemsRule(selector as never) as never);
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

        const errorsBeforeItems = errors.has(context.fieldPath) || this.hasErrorsForPathPrefix(errors, context.fieldPath);
        const validatedItems: Array<InferFieldOutput<Item>> = [];
        let anyItemFailed = false;

        for (let index = 0; index < rawValue.length; index++)
        {
            const itemRaw = rawValue[index];
            const itemPath = `${context.fieldPath}.${index}`;
            const itemContext: ValidationContext = {
                fieldPath: itemPath,
                rootData: context.rootData,
                attributeName: resolveAttributeName(itemPath, context.attributeOverrides),
                attributeOverrides: context.attributeOverrides,
                customMessages: context.customMessages,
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
            else if (outcome.kind === "error")
            {
                anyItemFailed = true;
            }
            // 'absent' on items is unusual but tolerated — skip the slot.
        }

        if (anyItemFailed)
        {
            return { kind: "error" };
        }

        // Run array-level rules over the validated array
        await super.executeValidation(validatedItems, context, errors, resolveNamedRule);

        if (!errorsBeforeItems && errors.has(context.fieldPath))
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
     * `nullableField` without going through `.nullable()` — a broken
     * FieldValidator invariant we fail loud on rather than silently
     * letting a `null` leak into a non-nullable array.
     */
    private pushNullItemSlot(validatedItems: Array<InferFieldOutput<Item>>): void
    {
        if (!this.itemValidator.isNullable())
        {
            throw new Error(
                "ArrayField: inner item validator emitted a null outcome but is not marked nullable. " +
                "FieldValidator invariant violated — `kind:\"null\"` outcomes must only originate from a `.nullable()` field."
            );
        }

        validatedItems.push(null as InferFieldOutput<Item>);
    }

    /**
     * Returns true if the ErrorBag already contains any error keyed at
     * a path that starts with `${prefix}.`. Used to detect whether
     * pre-existing item errors were present before this array's rules
     * ran (so a clean run of array-level rules doesn't get
     * misattributed as a fresh failure).
     */
    private hasErrorsForPathPrefix(errors: ErrorBag, prefix: string): boolean
    {
        const target = `${prefix}.`;
        for (const key of Object.keys(errors.all()))
        {
            if (key.startsWith(target))
            {
                return true;
            }
        }
        return false;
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
}
