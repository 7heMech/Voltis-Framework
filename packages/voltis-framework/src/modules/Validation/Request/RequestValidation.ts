import { ValidationException } from "@voltis/modules/Http/Exceptions/ValidationException";
import type { SchemaValidator } from "@voltis/modules/Validation/SchemaValidator";
import type { InferRequest } from "@voltis/modules/Validation/Types/InferSchema";

/**
 * Abstract base class for userland Form Request classes.
 *
 * A subclass declares its schema by overriding `schema()`, optionally
 * customises error messages via `messages()`, and optionally massages the
 * incoming data via `prepare()` before validation runs.
 *
 * Userland never calls the schema directly — the controller calls
 * `await context.request.validate(MyRequest)`, which instantiates the
 * subclass, runs `validateAgainst` with the request body, and either
 * returns the inferred validated payload or throws
 * {@link ValidationException} (caught by the framework's exception handler
 * chain and rendered as a 422).
 *
 * ```ts
 * export class CreateUserRequest extends RequestValidation
 * {
 *     public schema()
 *     {
 *         return v.schema({
 *             email: v.string().required().email(),
 *             name:  v.string().required().min(2),
 *         });
 *     }
 *
 *     public messages()
 *     {
 *         return { 'email.email': 'Please enter a valid email.' };
 *     }
 * }
 * ```
 */
export abstract class RequestValidation
{
    /**
     * Declare the schema this request validates against.
     *
     * Subclasses override with a concrete `v.schema({...})` return — the
     * inferred narrower return type drives `InferRequest<this>`, which is
     * what `request.validate(MyRequest)` resolves to. The base signature
     * uses `SchemaValidator<any>` so subclass return types are free to
     * narrow without invariance complaints.
     */
    public abstract schema(): SchemaValidator<any>;

    /**
     * Optional override: a flat record of `<field>.<rule>` keys mapped to
     * custom messages. Overrides the default English messages baked into
     * the rules.
     */
    public messages(): Record<string, string>
    {
        return {};
    }

    /**
     * Optional override: massage the raw request body before validation
     * runs.Common use: lowercase emails, trim whitespace, parse 
     * JSON-encoded fields.
     * 
     * The return value is what's actually fed into the schema, so the
     * shape may differ from the inbound request body.
     */
    public prepare(rawData: unknown): unknown
    {
        return rawData;
    }

    /**
     * Internal entry point used by `HttpRequest.validate` and
     * `v.validate`. Runs `prepare()` → `schema()` → schema validation,
     * either returning the typed payload or throwing
     * {@link ValidationException}.
     */
    public validateAgainst(rawData: unknown): InferRequest<this>
    {
        const prepared = this.prepare(rawData);
        const schemaValidator = this.schema();
        const customMessages = this.messages();

        const result = schemaValidator.runWithMessages(prepared, customMessages);

        if (result.success)
        {
            return result.data as InferRequest<this>;
        }

        throw new ValidationException(result.errors.all());
    }
}
