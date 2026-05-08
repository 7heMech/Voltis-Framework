import type { ErrorBag } from "@voltis/modules/Validation/ErrorBag";

/**
 * Internal value type emitted by the validation pipeline when a schema or
 * field fails. This is distinct from `ValidationException` (the HTTP-layer
 * exception in `voltis/http`) — only the boundary helpers (`v.validate(...)`,
 * `RequestValidation.validateAgainst(...)`) translate this into the HTTP
 * exception.
 */
export class ValidationFailure
{
    public readonly errors: ErrorBag;

    public constructor(errors: ErrorBag)
    {
        this.errors = errors;
    }
}
