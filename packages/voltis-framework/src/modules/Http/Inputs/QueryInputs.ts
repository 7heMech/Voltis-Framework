import type { InferAsOutput } from "@voltis/modules/Http/Inputs/InferAsOutput";
import { InputValueCoercer } from "@voltis/modules/Http/Inputs/InputValueCoercer";
import { Result } from "@voltis/modules/Utilities/Result";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import type { FieldValidator } from "@voltis/modules/Validation/FieldValidator";
import { SchemaValidator } from "@voltis/modules/Validation/SchemaValidator";

/**
 * Sync accessor for URL query parameters. Wraps the parsed
 * `URLSearchParams` from `request.url.searchParams` and adds:
 *
 * - flat string lookups (`get`, `getAll`, `has`, `filled`)
 * - bulk projections (`only`, `except`, `all`) returning frozen objects
 * - typed coercion (`as`, `tryAs`) that hands the raw string to a
 *   `v.*` validator after a small string-coercion pre-pass for the
 *   types where the wire format guarantees loss
 *   (see {@link InputValueCoercer}).
 *
 * The typed-coercion methods are intentionally `async` even though raw
 * access is sync. The async cost is real (`v.*` validators support
 * async rules via `runValidation`), and pretending it's sync would
 * either lock typed coercion out of half the validation vocabulary or
 * silently `await`-block under the hood. Async is the honest contract.
 *
 * Raw `URLSearchParams` remains accessible via `request.url.searchParams`
 * — `QueryInputs` is a convenience layer on top, not a wall.
 */
export class QueryInputs
{
    private readonly searchParams: URLSearchParams;

    public constructor(searchParams: URLSearchParams)
    {
        this.searchParams = searchParams;
    }

    /**
     * Get the first value for a query parameter. Returns `null` when
     * the key is not present. For repeated keys (`?tag=a&tag=b`), this
     * returns the first value — use {@link getAll} to retrieve every
     * value.
     */
    public get(name: string): string | null
    {
        return this.searchParams.get(name);
    }

    /**
     * Get every value for a query parameter, in URL order. Returns
     * an empty array when the key is not present.
     */
    public getAll(name: string): string[]
    {
        return this.searchParams.getAll(name);
    }

    /**
     * Whether the query string contains the key. Returns `true` even
     * when the value is the empty string (e.g. `?foo=` or bare
     * `?foo`). Use {@link filled} when an empty value should count as
     * absent.
     */
    public has(name: string): boolean
    {
        return this.searchParams.has(name);
    }

    /**
     * Whether the key is present AND its value is meaningful (i.e. not
     * the empty string). On the wire, the only way to express
     * "absent" in a URL is to omit the key entirely, so an empty
     * value (`?foo=`) is a deliberate user choice — but in nearly
     * every real form / search-box scenario it carries no signal and
     * should be treated the same as omission. {@link has} stays
     * available for callers that need to distinguish the two.
     */
    public filled(name: string): boolean
    {
        const value = this.searchParams.get(name);

        if (value === null)
        {
            return false;
        }

        return value.length > 0;
    }

    /**
     * Project the query string down to the named keys, last-value-wins
     * for repeated keys. Missing keys are omitted from the result
     * rather than included as `undefined`. The returned object is
     * frozen — callers should treat it as a read-only snapshot.
     */
    public only(names: readonly string[]): Readonly<Record<string, string>>
    {
        const result = QueryInputs.createEmptyView();

        for (const name of names)
        {
            const value = this.searchParams.get(name);

            if (value !== null)
            {
                result[name] = value;
            }
        }

        return Object.freeze(result);
    }

    /**
     * The inverse of {@link only}: every key in the query string except
     * the named ones. Repeated keys collapse last-value-wins. The
     * returned object is frozen.
     */
    public except(names: readonly string[]): Readonly<Record<string, string>>
    {
        const exclusions = new Set(names);
        const result = QueryInputs.createEmptyView();

        for (const [key, value] of this.searchParams.entries())
        {
            if (exclusions.has(key))
            {
                continue;
            }

            result[key] = value;
        }

        return Object.freeze(result);
    }

    /**
     * Every key/value in the query string as a flat record,
     * last-value-wins for repeated keys. Use {@link getAll} if you need
     * every value for a repeated key. The returned object is frozen.
     */
    public all(): Readonly<Record<string, string>>
    {
        const result = QueryInputs.createEmptyView();

        for (const [key, value] of this.searchParams.entries())
        {
            result[key] = value;
        }

        return Object.freeze(result);
    }

    /**
     * Build a null-prototype dictionary for the `only` / `except` /
     * `all` projections. Mirrors `BodyInputs` — the returned map must
     * be a pure key/value snapshot with no inherited members, so a
     * caller poking it by an untrusted key (`query.all()[userKey]`)
     * can never receive an `Object.prototype` value (`toString`,
     * `constructor`, `__proto__`) for a parameter that was never sent.
     * `query.get(...)` is already safe because it reads through
     * `URLSearchParams`, not a plain object.
     */
    private static createEmptyView(): Record<string, string>
    {
        return Object.create(null) as Record<string, string>;
    }

    /**
     * Validate a single query parameter against a `v.*` field
     * validator and return the typed value, or throw
     * {@link ValidationException} on failure. The returned type
     * follows the validator's `IsOptional` / `IsNullable` modifiers —
     * `.optional()` widens the return type with `| undefined`,
     * `.nullable()` widens it with `| null`.
     *
     * Wire-level strings are pre-coerced for the validator types
     * where the wire format guarantees loss (`NumberField`,
     * `BooleanField`) via {@link InputValueCoercer}; coercion is
     * deliberate, narrow, and never weakens the validator's own
     * checks. See `InputValueCoercer` for the full coercion contract.
     */
    public async as<Field extends FieldValidator<unknown, boolean, boolean>>(
        name: string,
        validator: Field
    ): Promise<InferAsOutput<Field>>
    {
        const rawValue = this.searchParams.get(name);
        const value = rawValue === null
            ? undefined
            : InputValueCoercer.coerceForValidator(rawValue, validator);

        const schema = new SchemaValidator({ [name]: validator });
        const outcome = await schema.validateWithoutThrow({ [name]: value });

        if (outcome.success)
        {
            return (outcome.data as Record<string, unknown>)[name] as InferAsOutput<Field>;
        }

        throw new ValidationException(outcome.errors.all());
    }

    /**
     * `Result`-returning counterpart to {@link as}. Returns
     * `Result.ok(value)` on success (or `Result.ok(null)` when the key
     * is absent and the validator permits it), and
     * `Result.error(ValidationException)` on failure. Mirrors the
     * existing `tryDateHeader` convention of collapsing "absent" and
     * "explicitly null" into `null` for the caller's branching
     * convenience.
     */
    public async tryAs<Field extends FieldValidator<unknown, boolean, boolean>>(
        name: string,
        validator: Field
    ): Promise<Result<InferAsOutput<Field> | null, ValidationException>>
    {
        const rawValue = this.searchParams.get(name);
        const value = rawValue === null
            ? undefined
            : InputValueCoercer.coerceForValidator(rawValue, validator);

        const schema = new SchemaValidator({ [name]: validator });
        const outcome = await schema.validateWithoutThrow({ [name]: value });

        if (outcome.success)
        {
            const resolved = (outcome.data as Record<string, unknown>)[name];
            return Result.ok((resolved ?? null) as InferAsOutput<Field> | null);
        }

        return Result.error(new ValidationException(outcome.errors.all()));
    }
}
