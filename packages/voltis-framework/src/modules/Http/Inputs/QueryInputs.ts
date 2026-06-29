import type { InferAsOutput } from "@voltis/modules/Http/Inputs/InferAsOutput";
import { InputValueCoercer } from "@voltis/modules/Http/Inputs/InputValueCoercer";
import { Result } from "@voltis/modules/Utilities/Result";
import { BracketKeyExpander } from "@voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";
import { KeyExpansionError } from "@voltis/modules/Utilities/BracketKeyExpander/Errors/KeyExpansionError";
import { MalformedInputException } from "@voltis/modules/Http/Exceptions/MalformedInputException";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import type { FieldValidator } from "@voltis/modules/Validation/FieldValidator";
import { SchemaValidator } from "@voltis/modules/Validation/SchemaValidator";

/**
 * A value in the expanded query view. Every query leaf is a string (the wire format carries no
 * other type), so the nested shape is a precise recursive union — narrower and more useful than
 * `unknown`. `query.get(...)` returns `QueryValue | null`; narrow with a `typeof` check, or reach
 * for {@link QueryInputs.as} for typed coercion, or `request.url.searchParams` for the raw flat
 * `string | null`.
 */
export type QueryValue = string | readonly QueryValue[] | { readonly [key: string]: QueryValue };

/**
 * Sync accessor for URL query parameters. Wraps the parsed `URLSearchParams` from
 * `request.url.searchParams` and adds:
 *
 * - structured lookups (`get`, `has`, `filled`), repeated-key access (`getAll`)
 * - bulk projections (`only`, `except`, `all`) returning frozen objects
 * - typed coercion (`as`, `tryAs`) that hands the raw string to a `v.*` validator after a small
 *   string-coercion pre-pass for the types where the wire format guarantees loss
 *   (see {@link InputValueCoercer}).
 *
 * When an expander is armed (the framework default), bracket-notation keys (`filter[status]`,
 * `tags[]`) are expanded into a nested object / array view, so `get` / `all` / `only` / `except`
 * return that structure — `get` returns {@link QueryValue}. Without an expander (e.g. a request
 * constructed directly in a test) the view is flat, exactly as the raw `URLSearchParams` reads.
 * `getAll`, `has`, `filled`, and the typed `as` / `tryAs` operate on the raw flat params regardless,
 * so repeated-key and scalar access is unchanged.
 *
 * The typed-coercion methods are intentionally `async` even though raw access is sync. The async
 * cost is real (`v.*` validators support async rules via `runValidation`), and pretending it's sync
 * would either lock typed coercion out of half the validation vocabulary or silently `await`-block
 * under the hood. Async is the honest contract.
 *
 * Raw `URLSearchParams` remains accessible via `request.url.searchParams` — `QueryInputs` is a
 * convenience layer on top, not a wall.
 */
export class QueryInputs
{
    private readonly searchParams: URLSearchParams;
    private readonly expander: BracketKeyExpander | null;
    private nestedViewCache: Readonly<Record<string, QueryValue>> | null;

    public constructor(searchParams: URLSearchParams, expander: BracketKeyExpander | null = null)
    {
        this.searchParams = searchParams;
        this.expander = expander;
        this.nestedViewCache = null;
    }

    /**
     * Get the value for a query parameter, or `null` when absent. With an expander armed this is the
     * expanded value — `get("filter")` for `?filter[status]=active` returns `{ status: "active" }`.
     * Without one it is the raw first value for the key (use {@link getAll} for every value of a
     * repeated key).
     */
    public get(name: string): QueryValue | null
    {
        if (this.expander === null)
        {
            return this.searchParams.get(name);
        }

        const view = this.nestedView(this.expander);

        return Object.prototype.hasOwnProperty.call(view, name) ? view[name] : null;
    }

    /**
     * Get every raw value for a query parameter, in URL order. Always reads the flat
     * `URLSearchParams`, so it is the escape hatch for repeated keys regardless of expansion.
     * Returns an empty array when the key is not present.
     */
    public getAll(name: string): string[]
    {
        return this.searchParams.getAll(name);
    }

    /**
     * Whether the raw query string contains the key. Returns `true` even when the value is the empty
     * string (e.g. `?foo=` or bare `?foo`). Use {@link filled} when an empty value should count as
     * absent.
     */
    public has(name: string): boolean
    {
        return this.searchParams.has(name);
    }

    /**
     * Whether the key is present AND its raw value is meaningful (i.e. not the empty string). On the
     * wire, the only way to express "absent" in a URL is to omit the key entirely, so an empty value
     * (`?foo=`) is a deliberate user choice — but in nearly every real form / search-box scenario it
     * carries no signal and should be treated the same as omission. {@link has} stays available for
     * callers that need to distinguish the two.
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
     * Project the query down to the named keys. With an expander armed this projects the expanded
     * view (values are {@link QueryValue}); otherwise it is the raw first value per key. Missing keys
     * are omitted rather than included as `undefined`. The returned object is frozen.
     */
    public only(names: readonly string[]): Readonly<Record<string, QueryValue>>
    {
        const result = QueryInputs.createEmptyView();

        if (this.expander !== null)
        {
            const view = this.nestedView(this.expander);

            for (const name of names)
            {
                if (Object.prototype.hasOwnProperty.call(view, name))
                {
                    result[name] = view[name];
                }
            }

            return Object.freeze(result);
        }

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
     * The inverse of {@link only}: every key except the named ones. With an expander armed this is
     * the expanded view minus those keys; otherwise the raw params, last-value-wins for repeats. The
     * returned object is frozen.
     */
    public except(names: readonly string[]): Readonly<Record<string, QueryValue>>
    {
        const exclusions = new Set(names);
        const result = QueryInputs.createEmptyView();

        if (this.expander !== null)
        {
            const view = this.nestedView(this.expander);

            for (const key of Object.keys(view))
            {
                if (exclusions.has(key))
                {
                    continue;
                }

                result[key] = view[key];
            }

            return Object.freeze(result);
        }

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
     * Every key/value as a frozen record. With an expander armed this is the full expanded view;
     * otherwise the raw params, last-value-wins for repeats (use {@link getAll} for every value of a
     * repeated key).
     */
    public all(): Readonly<Record<string, QueryValue>>
    {
        if (this.expander !== null)
        {
            return this.nestedView(this.expander);
        }

        const result = QueryInputs.createEmptyView();

        for (const [key, value] of this.searchParams.entries())
        {
            result[key] = value;
        }

        return Object.freeze(result);
    }

    /**
     * Validate a single query parameter against a `v.*` field validator and return the typed value,
     * or throw {@link ValidationException} on failure. Operates on the raw flat value: wire-level
     * strings are pre-coerced for the validator types where the wire format guarantees loss
     * (`NumberField`, `BooleanField`) via {@link InputValueCoercer}; coercion is deliberate, narrow,
     * and never weakens the validator's own checks.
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
     * `Result`-returning counterpart to {@link as}. Returns `Result.ok(value)` on success (or
     * `Result.ok(null)` when the key is absent and the validator permits it), and
     * `Result.error(ValidationException)` on failure.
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

    /**
     * Build (once) and memoise the expanded query view. Bracket-notation keys are expanded into a
     * nested object / array structure; a structural-limit breach surfaces as a 400
     * {@link MalformedInputException}. Query leaves are always strings, so the expander's generic
     * `unknown` output is narrowed to {@link QueryValue} here.
     */
    private nestedView(expander: BracketKeyExpander): Readonly<Record<string, QueryValue>>
    {
        if (this.nestedViewCache === null)
        {
            try
            {
                this.nestedViewCache = Object.freeze(
                    expander.expand(this.searchParams.entries()) as Record<string, QueryValue>
                );
            }
            catch (error)
            {
                if (error instanceof KeyExpansionError)
                {
                    throw MalformedInputException.fromExpansionError(error, "query");
                }

                throw error;
            }
        }

        return this.nestedViewCache;
    }

    /**
     * Build a null-prototype dictionary for the `only` / `except` / `all` projections. Mirrors
     * `BodyInputs` — the returned map must be a pure key/value snapshot with no inherited members, so
     * a caller poking it by an untrusted key (`query.all()[userKey]`) can never receive an
     * `Object.prototype` value (`toString`, `constructor`, `__proto__`) for a parameter that was
     * never sent.
     */
    private static createEmptyView(): Record<string, QueryValue>
    {
        return Object.create(null) as Record<string, QueryValue>;
    }
}
