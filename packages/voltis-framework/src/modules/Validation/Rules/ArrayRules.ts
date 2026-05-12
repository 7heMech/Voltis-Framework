import type { RuleResult, ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";
import { canonicalKey } from "@voltis/modules/Validation/Internal/canonicalKey";

/**
 * Array-level rules for `ArrayField`. These run AFTER per-item
 * validation has produced the validated array — so `value.length` is
 * the validated length and `value[i]` are the validated items.
 *
 * Per-item validation is owned by `ArrayField.executeValidation` and
 * does not live in this file.
 */

export class MinLengthArrayRule implements ValidationRule<unknown[]>
{
    public readonly name: string = "min";
    private readonly minimum: number;

    public constructor(minimum: number)
    {
        this.minimum = minimum;
    }

    public placeholders(): Record<string, unknown>
    {
        return { min: this.minimum };
    }

    public validate(value: unknown[]): RuleResult
    {
        if (value.length < this.minimum)
        {
            return "Must have at least :min items.";
        }

        return true;
    }
}

export class MaxLengthArrayRule implements ValidationRule<unknown[]>
{
    public readonly name: string = "max";
    private readonly maximum: number;

    public constructor(maximum: number)
    {
        this.maximum = maximum;
    }

    public placeholders(): Record<string, unknown>
    {
        return { max: this.maximum };
    }

    public validate(value: unknown[]): RuleResult
    {
        if (value.length > this.maximum)
        {
            return "Must have no more than :max items.";
        }

        return true;
    }
}

export class BetweenLengthArrayRule implements ValidationRule<unknown[]>
{
    public readonly name: string = "between";
    private readonly low: number;
    private readonly high: number;

    /**
     * Guards against inverted bounds at construction time. Both
     * arguments are plain numbers (no `FieldReference` support on
     * array-length rules), so the check is unconditional — an inverted
     * range can never validate any array, and silently accepting it
     * would produce confusing "always invalid" failures far from the
     * actual mistake in the schema definition.
     */
    public constructor(low: number, high: number)
    {
        if (low > high)
        {
            throw new Error(
                `BetweenLengthArrayRule received an inverted range: low (${low}) must not exceed high (${high}).`
            );
        }

        this.low = low;
        this.high = high;
    }

    public placeholders(): Record<string, unknown>
    {
        return { min: this.low, max: this.high };
    }

    public validate(value: unknown[]): RuleResult
    {
        if (value.length < this.low || value.length > this.high)
        {
            return "Must have between :min and :max items.";
        }

        return true;
    }
}

export class SizeArrayRule implements ValidationRule<unknown[]>
{
    public readonly name: string = "size";
    private readonly exact: number;

    public constructor(exact: number)
    {
        this.exact = exact;
    }

    public placeholders(): Record<string, unknown>
    {
        return { size: this.exact };
    }

    public validate(value: unknown[]): RuleResult
    {
        if (value.length !== this.exact)
        {
            return "Must contain exactly :size items.";
        }

        return true;
    }
}

/**
 * Configuration shape for `UniqueItemsRule`. The rule supports three
 * distinct comparison strategies, surfaced to userland through
 * `ArrayField.unique(...)` overloads and `ArrayField.uniqueByReference(...)`:
 *
 * - **`{ kind: "deep", selector }`** — structural deep-equality dedup,
 *   the default for `.unique()`. Items (or their projection through
 *   the optional selector) are hashed into a `Set` via `canonicalKey`,
 *   giving O(n) average performance. Correct for arrays of JSON-shaped
 *   objects.
 * - **`{ kind: "reference", selector }`** — reference-equality dedup,
 *   opt-in via `.uniqueByReference()`. Items (or their projection) go
 *   straight into a `Set`. Fast and correct for primitives or when
 *   userland controls the object instances.
 * - **`{ kind: "compare", compare }`** — pairwise custom-comparator
 *   dedup, opt-in via `.unique({ compare })`. Falls back to O(n²)
 *   comparison because there is no way to derive a hash key from a
 *   bivariate predicate. Use only when the comparison can't be
 *   expressed as a projection (e.g. case-insensitive string equality,
 *   tolerance-based numeric equality).
 */
export type UniqueItemsMode =
    | { readonly kind: "deep"; readonly selector: ((item: unknown) => unknown) | null }
    | { readonly kind: "reference"; readonly selector: ((item: unknown) => unknown) | null }
    | { readonly kind: "compare"; readonly compare: (a: unknown, b: unknown) => boolean };

export class UniqueItemsRule implements ValidationRule<unknown[]>
{
    public readonly name: string = "unique";
    private readonly mode: UniqueItemsMode;

    public constructor(mode: UniqueItemsMode)
    {
        this.mode = mode;
    }

    public validate(value: unknown[]): RuleResult
    {
        if (this.mode.kind === "compare")
        {
            return this.validateByPairwiseComparator(value, this.mode.compare);
        }

        return this.validateByHashKey(value);
    }

    /**
     * Hash-based dedup — O(n) average. Used for both `deep` and
     * `reference` modes. The difference is purely how each item is
     * turned into a `Set` key: `deep` runs `canonicalKey` to produce a
     * structural string, `reference` uses the item (or its projection)
     * directly so the `Set`'s `SameValueZero` semantics decide
     * equality.
     */
    private validateByHashKey(value: unknown[]): RuleResult
    {
        const selector = this.mode.kind === "compare" ? null : this.mode.selector;
        const useDeepEquality = this.mode.kind === "deep";
        const seen = new Set<unknown>();

        for (const item of value)
        {
            const projected = selector === null ? item : selector(item);
            const key = useDeepEquality ? canonicalKey(projected) : projected;

            if (seen.has(key))
            {
                return "Items must be unique.";
            }

            seen.add(key);
        }

        return true;
    }

    /**
     * Pairwise dedup — O(n²). The custom comparator might decide
     * equality on bases that can't be hashed (a tolerance window, a
     * locale-aware string equality, a fuzzy match), so we have to
     * test every previously-seen item against the candidate. Reserved
     * for the `.unique({ compare })` opt-in.
     */
    private validateByPairwiseComparator(
        value: unknown[],
        compare: (a: unknown, b: unknown) => boolean
    ): RuleResult
    {
        for (let candidateIndex = 1; candidateIndex < value.length; candidateIndex++)
        {
            const candidate = value[candidateIndex];

            for (let priorIndex = 0; priorIndex < candidateIndex; priorIndex++)
            {
                if (compare(candidate, value[priorIndex]))
                {
                    return "Items must be unique.";
                }
            }
        }

        return true;
    }
}
