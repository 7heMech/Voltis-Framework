import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";
import type { NamedRuleResolver } from "#voltis/modules/Validation/FieldValidator";
import { DataNormaliser } from "#voltis/modules/Validation/Normalisation/DataNormaliser";
import type { SchemaValidator } from "#voltis/modules/Validation/SchemaValidator";
import type { InferValidation } from "#voltis/modules/Validation/Types/InferSchema";
import { getGlobalNamedRuleResolver } from "#voltis/modules/Validation/Internal/GlobalRuleResolverAccessor";

/**
 * Channel-agnostic abstract base for declarative validation classes.
 *
 * Every channel's validation abstraction shares this exact contract —
 * declare a schema by overriding `schema()`, optionally customise
 * error messages via `messages()`, map field paths to display names
 * via `attributes()`, and massage raw data via `prepare()` before the
 * schema runs. `RequestValidation` (HTTP form requests) and
 * `CommandValidation` (console command input) differ only in where
 * their raw data comes from; the pipeline lives here so both channels
 * validate identically — one engine, one message convention, one place
 * to add custom rules.
 *
 * Framework-internal as a direct extension point: userland always
 * extends the channel-specific subclass, never this base. It is
 * deliberately not exported from `voltis/validation`.
 */
export abstract class ValidationDefinition
{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- holds what `schema()` returns, whose parameters are `any` for the reason its docblock gives.
    private builtSchema: SchemaValidator<any, any, any> | null = null;

    /**
     * Declare the schema this class validates against.
     *
     * Subclasses override with a concrete `v.schema({...})` return —
     * the inferred narrower return type drives `InferValidation<this>`,
     * which is what the channel entry points resolve to. All three
     * parameters are `any` so subclass return types are free to narrow
     * without invariance complaints: `any` frees the shape, and the two
     * flag slots free the presence state a root-level `.optional()` /
     * `.nullable()` chain sets. A `false` default would reject such a
     * subclass outright (a literal `true` is not assignable to `false`),
     * because `FieldValidator` materialises the flags as real declared
     * members rather than free-floating phantom types.
     *
     * `any` rather than `boolean` in the flag slots is load-bearing, not
     * cosmetic. `validateAgainst` returns `InferValidation<this>`, so a
     * subclass only satisfies this base structurally when its payload is
     * assignable to the base's. `[any] extends [true]` holds, so the
     * base's own payload widens to include `null` / `undefined` and
     * therefore accommodates a root-modified subclass; `boolean` fails
     * that check and the subclass stops satisfying `ValidationDefinition`.
     * The widening stays confined to unresolved flags — a subclass whose
     * `schema()` return type is inferred (the documented pattern) resolves
     * them to literals, so its payload is exactly as narrow as its chain.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the docblock above gives the reason.
    public abstract schema(): SchemaValidator<any, any, any>;

    /**
     * The schema instance for this class, built once per instance and
     * reused. Every consumer resolves the schema through here — the HTTP
     * layer's schema-guided form coercion, the console layer's argv
     * coercion, and `validateAgainst`'s run — so a single validate call
     * builds one `SchemaValidator` tree, and coercion is always guided
     * by the exact instance that subsequently validates. Safe to
     * memoise because `schema()` is a declarative hook and validator
     * instances are reusable across runs (an `ArrayField` already runs
     * one item validator against every element).
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- returns what `schema()` returns; see its docblock.
    public resolveSchema(): SchemaValidator<any, any, any>
    {
        this.builtSchema ??= this.schema();
        return this.builtSchema;
    }

    /**
     * Optional override: a flat record of `<field>.<rule>` keys mapped
     * to custom messages. Wildcard patterns (`tags.*.name.required`)
     * match any matching concrete path. Overrides the default English
     * messages baked into the rules.
     *
     * Messages may include `:placeholder` tokens — the framework
     * substitutes `:attribute` plus any rule-specific placeholders
     * (`:min`, `:max`, `:reference`, etc.).
     */
    public messages(): Record<string, string>
    {
        return {};
    }

    /**
     * Optional override: a flat record of field paths mapped to
     * human-readable display names, substituted into `:attribute`
     * placeholders. When omitted, the field path is humanised
     * (`accountType.companyName` → `account type company name`).
     */
    public attributes(): Record<string, string>
    {
        return {};
    }

    /**
     * Optional override: massage the raw data before validation runs.
     *
     * The method is `async` so implementations can perform IO during
     * pre-processing — decoding a JWT, querying a lookup table,
     * coercing values through a service resolved from the DI
     * container — without having to fight the type system. Synchronous
     * overrides remain trivial: `async` wraps a plain return value
     * in a `Promise` automatically.
     *
     * Common uses: lowercase emails, trim whitespace, parse
     * JSON-encoded fields, normalise enum casings, attach derived
     * values.
     *
     * The return value replaces the raw data — the schema sees only
     * the prepared form, so the prepared shape may differ from the
     * inbound data. Keep transformations defensive (the raw data
     * could be any value) and prefer narrow type checks over
     * assumptions.
     */
    public async prepare(rawData: unknown): Promise<unknown>
    {
        return rawData;
    }

    /**
     * Open a fluent `DataNormaliser` chain over `rawData`. Intended for
     * use inside `prepare()` as an opt-in replacement for hand-written
     * `typeof` / `Array.isArray` plumbing:
     *
     * ```ts
     * public override async prepare(rawData: unknown): Promise<unknown>
     * {
     *     return this.normalise(rawData)
     *         .trim('title', 'location', 'attendees.*.email')
     *         .toLowerCase('attendees.*.email');
     * }
     * ```
     *
     * The returned builder is thenable, so returning it directly from
     * the async `prepare()` resolves to the shaped payload. The manual
     * approach (returning a hand-built object) remains fully supported
     * and can be mixed with `normalise()` when the chain isn't
     * expressive enough — `normalise()` is a convenience, never a
     * requirement.
     *
     * See `DataNormaliser` for the full list of supported chain
     * methods and their wildcard / defensive semantics.
     */
    public normalise(rawData: unknown): DataNormaliser
    {
        return new DataNormaliser(rawData);
    }

    /**
     * The shared validation pipeline every channel entry point funnels
     * through: `prepare()` → `resolveSchema()` → schema validation,
     * either returning the typed payload or throwing
     * `ValidationException` (rendered per channel — 422 on HTTP, exit
     * code 2 with styled field errors on the console).
     *
     * `v.validate(data, shape)` does NOT route through here — it
     * builds its own `SchemaValidator` from the supplied shape and
     * calls `validateWithoutThrow` directly. That's by design:
     * `v.validate` is the ad-hoc top-level helper, while this class is
     * the declarative abstraction layered on top of the same schema
     * machinery.
     *
     * `resolveNamedRule` defaults to the framework-global resolver
     * (set during `ValidationFrameworkModule.register`). Pass an
     * explicit resolver for tests or for ad-hoc use outside the
     * framework's DI context.
     */
    public async validateAgainst(
        rawData: unknown,
        resolveNamedRule: NamedRuleResolver | null = null
    ): Promise<InferValidation<this>>
    {
        const prepared = await this.prepare(rawData);
        const schemaValidator = this.resolveSchema();
        const customMessages = this.messages();
        const attributeOverrides = this.attributes();
        const resolver = resolveNamedRule ?? getGlobalNamedRuleResolver();

        const result = await schemaValidator.runWithMessages(prepared, customMessages, attributeOverrides, resolver);

        if (result.success)
        {
            return result.data as InferValidation<this>;
        }

        throw new ValidationException(result.errors.all());
    }
}
