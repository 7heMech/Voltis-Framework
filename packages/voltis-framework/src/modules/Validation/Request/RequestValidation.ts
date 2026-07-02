import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import type { NamedRuleResolver } from "@voltis/modules/Validation/FieldValidator";
import { DataNormaliser } from "@voltis/modules/Validation/Normalisation/DataNormaliser";
import type { SchemaValidator } from "@voltis/modules/Validation/SchemaValidator";
import type { InferRequest } from "@voltis/modules/Validation/Types/InferSchema";
import { getGlobalNamedRuleResolver } from "@voltis/modules/Validation/Internal/GlobalRuleResolverAccessor";

/**
 * Abstract base class for userland Form Request classes.
 *
 * A subclass declares its schema by overriding `schema()`, optionally
 * customises error messages via `messages()`, optionally maps raw field
 * paths to display names via `attributes()`, and optionally massages
 * the incoming data via `prepare()` before validation runs.
 *
 * Userland never calls the schema directly — the controller calls
 * `await context.request.validate(MyRequest)`, which instantiates the
 * subclass, runs `validateAgainst` with the request body, and either
 * returns the inferred validated payload or throws
 * `ValidationException` (caught by the framework's exception handler
 * chain and rendered as a 422).
 *
 * ```ts
 * export class CreateUserRequest extends RequestValidation
 * {
 *     public override schema()
 *     {
 *         return v.schema({
 *             email: v.string().required().email(),
 *             name:  v.string().required().min(2),
 *         });
 *     }
 *
 *     public override messages()
 *     {
 *         return { 'email.email': 'Please enter a valid email.' };
 *     }
 *
 *     public override attributes()
 *     {
 *         return { 'email': 'Email Address' };
 *     }
 * }
 * ```
 */
export abstract class RequestValidation
{
    private builtSchema: SchemaValidator<any> | null = null;

    /**
     * Declare the schema this request validates against.
     *
     * Subclasses override with a concrete `v.schema({...})` return —
     * the inferred narrower return type drives `InferRequest<this>`,
     * which is what `request.validate(MyRequest)` resolves to. The
     * base signature uses `SchemaValidator<any>` so subclass return
     * types are free to narrow without invariance complaints.
     */
    public abstract schema(): SchemaValidator<any>;

    /**
     * The schema instance for this request, built once per instance and
     * reused. Every consumer resolves the schema through here — the HTTP
     * layer's schema-guided form coercion and `validateAgainst`'s run —
     * so a single `request.validate(...)` call builds one
     * `SchemaValidator` tree, and coercion is always guided by the exact
     * instance that subsequently validates. Safe to memoise because
     * `schema()` is a declarative hook and validator instances are
     * reusable across runs (an `ArrayField` already runs one item
     * validator against every element).
     */
    public resolveSchema(): SchemaValidator<any>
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
     * Optional override: massage the raw request body before
     * validation runs.
     *
     * The method is `async` so implementations can perform IO during
     * pre-processing — decoding a JWT, querying a lookup table,
     * coercing values through a service resolved from the DI
     * container — without having to fight the type system. Synchronous
     * overrides remain trivial: `async` wraps a plain return value
     * in a `Promise` automatically.
     *
     * Common uses: lowercase emails, trim whitespace, parse
     * JSON-encoded fields, normalise enum casings, attach values
     * derived from request headers (e.g. the authenticated user's id).
     *
     * The return value replaces the raw body — the schema sees only
     * the prepared form, so the prepared shape may differ from the
     * inbound body. Keep transformations defensive (the raw body
     * could be any JSON value) and prefer narrow type checks over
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
     * Internal entry point used by `HttpRequest.validate(MyRequest)`
     * (the controller-side `await context.request.validate(...)`
     * call site). Runs `prepare()` → `resolveSchema()` → schema
     * validation, either returning the typed payload or throwing
     * `ValidationException`.
     *
     * `v.validate(data, shape)` does NOT route through here — it
     * builds its own `SchemaValidator` from the supplied shape and
     * calls `validateWithoutThrow` directly, bypassing
     * `RequestValidation` entirely. That's by design: `v.validate`
     * is the ad-hoc top-level helper, while `RequestValidation` is
     * the form-request abstraction layered on top of the same
     * schema machinery for HTTP requests.
     *
     * `resolveNamedRule` defaults to the framework-global resolver
     * (set during `ValidationFrameworkModule.register`). Pass an
     * explicit resolver for tests or for ad-hoc use outside the
     * framework's DI context.
     */
    public async validateAgainst(
        rawData: unknown,
        resolveNamedRule: NamedRuleResolver | null = null
    ): Promise<InferRequest<this>>
    {
        const prepared = await this.prepare(rawData);
        const schemaValidator = this.resolveSchema();
        const customMessages = this.messages();
        const attributeOverrides = this.attributes();
        const resolver = resolveNamedRule ?? getGlobalNamedRuleResolver();

        const result = await schemaValidator.runWithMessages(prepared, customMessages, attributeOverrides, resolver);

        if (result.success)
        {
            return result.data as InferRequest<this>;
        }

        throw new ValidationException(result.errors.all());
    }
}
