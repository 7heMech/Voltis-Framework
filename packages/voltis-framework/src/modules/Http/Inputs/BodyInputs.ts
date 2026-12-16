import { ContentTypeHeader } from "#voltis/modules/Http/Headers/ContentTypeHeader";
import { HttpRequestBody } from "#voltis/modules/Http/HttpRequestBody";
import type { InferAsOutput } from "#voltis/modules/Http/Inputs/InferAsOutput";
import { InputValueCoercer } from "#voltis/modules/Http/Inputs/InputValueCoercer";
import { InputViewFreezer } from "#voltis/modules/Http/Inputs/InputViewFreezer";
import { Result } from "#voltis/modules/Utilities/Result/Result";
import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";
import type { FieldValidator } from "#voltis/modules/Validation/FieldValidator";
import { SchemaValidator } from "#voltis/modules/Validation/SchemaValidator";
import { BracketKeyExpander } from "#voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";
import { KeyExpansionError } from "#voltis/modules/Utilities/BracketKeyExpander/Errors/KeyExpansionError";
import { KeyExpansionErrorTranslator } from "#voltis/modules/Http/Inputs/KeyExpansionErrorTranslator";
import { RequestInputSurface } from "#voltis/modules/Http/Enums/RequestInputSurface";
import { InputPrototypeKeyGuard } from "#voltis/modules/Http/Inputs/InputPrototypeKeyGuard";

/**
 * Async accessor for parsed request body fields. Sits on top of
 * {@link HttpRequestBody} and exposes the same flat-lookup,
 * bulk-projection, and typed-coercion vocabulary as
 * {@link QueryInputs} — so userland thinks of "input" the same way
 * regardless of source.
 *
 * Every method is `async` because the body itself is async: Bun reads
 * the body off a stream, and JSON / FormData parsing both touch that
 * stream. The parse is cached on first access via
 * `HttpRequestBody`'s memoised promises, so calling `body.get('a')`
 * and `body.get('b')` re-uses the same parsed payload — no re-parse
 * on subsequent calls.
 *
 * Body content-type detection:
 * - `application/json` (or any `+json` suffix) → parsed as JSON;
 *   `{ key: value }` objects become the view directly. Non-object
 *   JSON (arrays, scalars, `null`) collapses to an empty view —
 *   those shapes aren't key-addressable, so inventing keys for them
 *   would be misleading. Userland wanting raw access to those
 *   shapes still has `request.json()`.
 * - `application/x-www-form-urlencoded` or `multipart/form-data` →
 *   parsed as `FormData`, then expanded from bracket-notation keys
 *   (`user[name]`, `tags[]`) into a nested object / array view when an
 *   expander is armed (the framework default), or a flat last-value-wins
 *   object otherwise. File parts pass through unchanged as `File` values;
 *   a richer `UploadedFile` abstraction is not part of this surface.
 * - Missing Content-Type → treated as JSON, matching the existing
 *   convention in `HttpRequest.detectValidationBodyKind`.
 * - Anything else → empty view. Body data of that shape isn't
 *   key-addressable, so it would be misleading to invent keys for it.
 *
 * Raw whole-body parsers (`request.json()`, `request.text()`,
 * `request.formData()`, `request.bytes()`, `request.arrayBuffer()`,
 * `request.rawBody()`) are kept on `HttpRequest` itself — `BodyInputs`
 * is a convenience layer for field-level access, not a replacement
 * for whole-body reads.
 */
export class BodyInputs
{
    private readonly bodyInstance: HttpRequestBody;
    private readonly contentTypeHeader: string | null;
    private readonly expander: BracketKeyExpander;
    private parsedViewPromise: Promise<Readonly<Record<string, unknown>>> | null;

    public constructor(
        bodyInstance: HttpRequestBody,
        contentTypeHeader: string | null,
        expander: BracketKeyExpander
    )
    {
        this.bodyInstance = bodyInstance;
        this.contentTypeHeader = contentTypeHeader;
        this.expander = expander;
        this.parsedViewPromise = null;
    }

    /**
     * Get the value for a body field, or `null` when absent. Returns
     * the raw parsed value with its original type intact: a JSON
     * number stays a `number`, a JSON boolean stays a `boolean`,
     * form-encoded values arrive as `string`. Use {@link as} when you
     * need a guaranteed type and the framework's validator vocabulary.
     */
    public async get(name: string): Promise<unknown | null>
    {
        const view = await this.getView();

        // Guard with hasOwnProperty so a key the client never sent
        // resolves to null — never an inherited `Object.prototype`
        // member (`toString`, `constructor`, `valueOf`, `__proto__`).
        // This mirrors every sibling accessor (`has`, `filled`,
        // `only`, `as`) and matters most when the key is
        // attacker-influenced: `body.get(userSuppliedKey)` must not
        // hand back a function for `"toString"`. The view is also
        // built with a null prototype (see `createEmptyView`) so this
        // is defence-in-depth rather than the only line.
        if (!Object.prototype.hasOwnProperty.call(view, name))
        {
            return null;
        }

        const value = view[name];

        return value === undefined ? null : value;
    }

    /**
     * Whether the body contains the given key. Returns `true` even
     * when the value is `null` (an explicit JSON null counts as
     * "present"). Use {@link filled} when an empty / null / empty-array
     * value should count as absent.
     */
    public async has(name: string): Promise<boolean>
    {
        const view = await this.getView();
        return Object.prototype.hasOwnProperty.call(view, name);
    }

    /**
     * Whether the key is present AND the value is meaningful. "Empty"
     * here covers `null`, `undefined`, the empty string, and the
     * empty array — the shapes that a form / JSON client typically
     * sends to mean "the user submitted nothing for this field".
     * Empty objects (`{}`) deliberately do NOT count as empty: an
     * empty object is a real, intentionally-empty value (think of a
     * `settings: {}` payload that explicitly clears every key).
     */
    public async filled(name: string): Promise<boolean>
    {
        const view = await this.getView();

        if (!Object.prototype.hasOwnProperty.call(view, name))
        {
            return false;
        }

        const value = view[name];

        if (value === null || value === undefined)
        {
            return false;
        }

        if (typeof value === "string")
        {
            return value.length > 0;
        }

        if (Array.isArray(value))
        {
            return value.length > 0;
        }

        return true;
    }

    /**
     * Project the body down to the named keys. Missing keys are
     * omitted from the result rather than included as `undefined`.
     * The returned object is frozen — treat it as a read-only
     * snapshot.
     */
    public async only(names: readonly string[]): Promise<Readonly<Record<string, unknown>>>
    {
        const view = await this.getView();
        const result = BodyInputs.createEmptyView();

        for (const name of names)
        {
            if (Object.prototype.hasOwnProperty.call(view, name))
            {
                result[name] = view[name];
            }
        }

        return Object.freeze(result);
    }

    /**
     * The inverse of {@link only}: every key in the parsed body except
     * the named ones. Returned object is frozen.
     */
    public async except(names: readonly string[]): Promise<Readonly<Record<string, unknown>>>
    {
        const view = await this.getView();
        const exclusions = new Set(names);
        const result = BodyInputs.createEmptyView();

        for (const [key, value] of Object.entries(view))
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
     * Every key/value in the parsed body as a flat record. For
     * non-object JSON bodies (arrays, scalars, `null`) this returns
     * an empty object — those bodies aren't key-addressable. Use
     * `request.json()` directly when you need raw access to those
     * shapes. Returned object is frozen.
     */
    public async all(): Promise<Readonly<Record<string, unknown>>>
    {
        return await this.getView();
    }

    /**
     * Validate a single body field against a `v.*` field validator and
     * return the typed value, or throw {@link ValidationException} on
     * failure. The returned type follows the validator's `IsOptional` /
     * `IsNullable` modifiers — `.optional()` widens the return type
     * with `| undefined`, `.nullable()` widens it with `| null`.
     *
     * For form-encoded bodies, wire-level strings are pre-coerced via
     * {@link InputValueCoercer} for the validator types where the wire
     * format guarantees loss (`NumberField`, `BooleanField`). JSON
     * body values arrive already-typed, so coercion short-circuits
     * for them — see `InputValueCoercer` for the full contract.
     */
    public async as<Field extends FieldValidator<unknown, boolean, boolean>>(
        name: string,
        validator: Field
    ): Promise<InferAsOutput<Field>>
    {
        const view = await this.getView();
        const rawValue = Object.prototype.hasOwnProperty.call(view, name)
            ? view[name]
            : undefined;
        const value = InputValueCoercer.coerceForValidator(rawValue, validator);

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
     * `Result.ok(value)` on success (or `Result.ok(null)` when the
     * key is absent and the validator permits it), and
     * `Result.error(ValidationException)` on failure. Mirrors the
     * existing `tryDateHeader` convention of collapsing absence and
     * explicit null into `null` for the caller's branching
     * convenience.
     */
    public async tryAs<Field extends FieldValidator<unknown, boolean, boolean>>(
        name: string,
        validator: Field
    ): Promise<Result<InferAsOutput<Field> | null, ValidationException>>
    {
        const view = await this.getView();
        const rawValue = Object.prototype.hasOwnProperty.call(view, name)
            ? view[name]
            : undefined;
        const value = InputValueCoercer.coerceForValidator(rawValue, validator);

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
     * Lazy parsing with memoisation. The first method call kicks off
     * parsing; every subsequent call resolves the cached promise.
     * `HttpRequestBody`'s own caching (`json` / `text` / `bytes` /
     * `formData` promises) means even if `request.json()` is called
     * directly elsewhere on the lifecycle, the body stream is read
     * exactly once.
     */
    private async getView(): Promise<Readonly<Record<string, unknown>>>
    {
        if (this.parsedViewPromise === null)
        {
            this.parsedViewPromise = this.buildView();
        }

        return await this.parsedViewPromise;
    }

    private async buildView(): Promise<Readonly<Record<string, unknown>>>
    {
        // Guarded here as well as in the underlying body reads: the
        // bodiless early-return below would otherwise hand back an empty
        // view on a request whose body was claimed by bodyStream() —
        // the one-shot contract must fail loud on every buffered surface.
        // The rejection memoises via getView(), matching the body layer's
        // memoise-rejection semantics.
        this.bodyInstance.assertNotStreamed("build the request body view");

        if (!this.bodyInstance.hasBody)
        {
            return Object.freeze(BodyInputs.createEmptyView());
        }

        const mediaType = this.detectMediaType();

        if (mediaType === "json")
        {
            return await this.buildJsonView();
        }

        if (mediaType === "form")
        {
            return await this.buildFormView();
        }

        return Object.freeze(BodyInputs.createEmptyView());
    }

    /**
     * Build a null-prototype dictionary for body data. The body view
     * must be a PURE key/value map with no inherited members, so that
     * neither the accessors (`get`, `all`, ...) nor a caller poking
     * the returned object (`(await body.all())[key]`) can ever surface
     * an `Object.prototype` value (`toString`, `constructor`,
     * `valueOf`, `__proto__`) for a key the client never submitted.
     * A plain `{}` inherits all of those; `Object.create(null)` does
     * not. Used for the parsed view and for the `only` / `except`
     * projections.
     */
    private static createEmptyView(): Record<string, unknown>
    {
        return Object.create(null) as Record<string, unknown>;
    }

    private detectMediaType(): "json" | "form" | "other"
    {
        if (this.contentTypeHeader === null || this.contentTypeHeader.length === 0)
        {
            // Matches `HttpRequest.detectValidationBodyKind`'s convention —
            // a missing Content-Type is treated as JSON so simple
            // clients (including a great many `curl` invocations)
            // keep working.
            return "json";
        }

        const parsed = ContentTypeHeader.parse(this.contentTypeHeader);
        const mediaType = parsed.mediaType;

        if (parsed.isJson())
        {
            return "json";
        }

        if (mediaType === "application/x-www-form-urlencoded" || mediaType === "multipart/form-data")
        {
            return "form";
        }

        return "other";
    }

    private async buildJsonView(): Promise<Readonly<Record<string, unknown>>>
    {
        const parsed = await this.bodyInstance.json<unknown>();

        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
        {
            return Object.freeze(BodyInputs.createEmptyView());
        }

        // Copy the parsed own-enumerable keys onto a null-prototype map, so a key the
        // client never sent (`toString`, `constructor`) never resolves to an inherited
        // member. `json()` has already refused a key that could change a prototype; the
        // target has no prototype chain besides, so `Object.assign`'s [[Set]] can only
        // write own data properties. The nested values arrive already deep-frozen from
        // `json()` (they are shared references); freezing this null-prototype top-level
        // copy the same way as `buildFormView` makes the whole view immutable at every depth.
        const view = BodyInputs.createEmptyView();
        Object.assign(view, parsed as Record<string, unknown>);

        return InputViewFreezer.freeze(view);
    }

    private async buildFormView(): Promise<Readonly<Record<string, unknown>>>
    {
        const formData = await this.bodyInstance.formData();
        let view = this.expandFormData(formData);

        // The expander keeps a `__proto__` or `constructor[prototype]` field as an
        // own key of a null-prototype object, harmless to read but able to change
        // a prototype once merged into an ordinary object. Refuse it here, before
        // the input transforms, the view's readers or validation can see it.
        InputPrototypeKeyGuard.refuseDangerousKeys(view, RequestInputSurface.Body);

        // Apply the same input-transform runner the JSON path uses, read back
        // from the body instance so there is a single source of truth. JSON is
        // transformed inside `HttpRequestBody.json()`, so it is deliberately NOT
        // re-applied in `buildJsonView()` — applying it here, on the form path
        // only, keeps every parsed body normalised exactly once. The runner walks
        // the (possibly nested) view recursively, so expanded leaves are trimmed /
        // null-converted for free.
        const runner = this.bodyInstance.inputTransformRunnerOrNull();

        if (runner !== null)
        {
            view = runner(view) as Record<string, unknown>;
        }

        return InputViewFreezer.freeze(view);
    }

    /**
     * Build the form view from the parsed `FormData` by expanding bracket-notation keys
     * (`user[name]` → `{ user: { name } }`, `tags[]` → an array). A structural-limit breach (too
     * deep / too many fields) surfaces as a 400 {@link MalformedInputException}.
     */
    private expandFormData(formData: FormData): Record<string, unknown>
    {
        try
        {
            return this.expander.expand(formData.entries());
        }
        catch (error)
        {
            if (error instanceof KeyExpansionError)
            {
                throw KeyExpansionErrorTranslator.toHttpException(error, RequestInputSurface.Body);
            }

            throw error;
        }
    }
}
