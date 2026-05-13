/**
 * A Rust-inspired typed return value for functions where failure is part of
 * the API surface — config lookups, parsers, validators, finders where
 * "not found" is a normal outcome.
 *
 * `Result` does not replace exceptions. The framework's exception system
 * (`DomainException`, `AppException`, `HttpExceptionHandler`, prototype-chain
 * dispatch) remains the cross-cutting infrastructure for unwinding failures
 * across layers. `Result` is an *opt-in*, *per-call-site* alternative that
 * makes a single function's possible failure explicit in its signature.
 *
 * The `error` slot is constrained to `Error` — but the documented convention
 * is to hold a `DomainException` / `AppException` (or descendants) so the
 * framework keeps a single error taxonomy. `result.unwrap()` re-throws the
 * held exception, which means existing handler dispatch keeps working
 * unchanged when callers prefer the throw path.
 *
 * Two ways to discriminate, both fully narrowing:
 *
 *   1. Property discriminant:
 *        if (result.ok) use(result.value); else handle(result.error);
 *
 *   2. Type predicate:
 *        if (result.isOk()) use(result.value); else handle(result.error);
 */

export class OkResult<OkType, ErrorType extends Error>
{
    public readonly ok = true as const;
    public readonly value: OkType;
    public readonly error: undefined = undefined;

    public constructor(value: OkType)
    {
        this.value = value;
    }

    public isOk(): this is OkResult<OkType, ErrorType>
    {
        return true;
    }

    public isError(): this is ErrorResult<OkType, ErrorType>
    {
        return false;
    }

    public unwrap(): OkType
    {
        return this.value;
    }

    public unwrapOr(_fallback: OkType): OkType
    {
        return this.value;
    }

    public unwrapOrElse(_recover: (error: ErrorType) => OkType): OkType
    {
        return this.value;
    }

    public map<NewOk>(transform: (value: OkType) => NewOk): OkResult<NewOk, ErrorType>
    {
        return new OkResult(transform(this.value));
    }

    public mapError<NewError extends Error>(_transform: (error: ErrorType) => NewError): OkResult<OkType, NewError>
    {
        return this as unknown as OkResult<OkType, NewError>;
    }

    public match<MatchOutput>(handlers: { ok: (value: OkType) => MatchOutput; error: (error: ErrorType) => MatchOutput }): MatchOutput
    {
        return handlers.ok(this.value);
    }
}

export class ErrorResult<OkType, ErrorType extends Error>
{
    public readonly ok = false as const;
    public readonly value: undefined = undefined;
    public readonly error: ErrorType;

    public constructor(error: ErrorType)
    {
        this.error = error;
    }

    public isOk(): this is OkResult<OkType, ErrorType>
    {
        return false;
    }

    public isError(): this is ErrorResult<OkType, ErrorType>
    {
        return true;
    }

    /**
     * Re-throws the held exception. This is the bridge back into the
     * framework's exception system — `Result.error` always holds an
     * `Exception` (by convention), so `unwrap()` integrates with existing
     * `ControllerExceptionHandler` / `HttpExceptionHandler` dispatch
     * without any extra plumbing.
     *
     * Calling `unwrap()` reflexively defeats the point of `Result`. If
     * you find yourself doing it on every call site, the function should
     * have thrown directly.
     */
    public unwrap(): never
    {
        throw this.error;
    }

    public unwrapOr(fallback: OkType): OkType
    {
        return fallback;
    }

    public unwrapOrElse(recover: (error: ErrorType) => OkType): OkType
    {
        return recover(this.error);
    }

    public map<NewOk>(_transform: (value: OkType) => NewOk): ErrorResult<NewOk, ErrorType>
    {
        return this as unknown as ErrorResult<NewOk, ErrorType>;
    }

    public mapError<NewError extends Error>(transform: (error: ErrorType) => NewError): ErrorResult<OkType, NewError>
    {
        return new ErrorResult(transform(this.error));
    }

    public match<MatchOutput>(handlers: { ok: (value: OkType) => MatchOutput; error: (error: ErrorType) => MatchOutput }): MatchOutput
    {
        return handlers.error(this.error);
    }
}

export type Result<OkType, ErrorType extends Error> = OkResult<OkType, ErrorType> | ErrorResult<OkType, ErrorType>;

// Static factories live on a const value that shares the `Result` name
// with the discriminated-union type alias above. TypeScript permits a
// type and a value to share a name; the type carries `Result<O, E>` for
// annotations while the const carries `Result.ok` / `Result.error` for
// construction. The union (not an abstract class hierarchy) is what
// makes `if (result.ok)` narrow `.value` / `.error` correctly.
export const Result = {
    ok: function<OkType>(value: OkType): OkResult<OkType, never>
    {
        return new OkResult(value);
    },

    error: function<ErrorType extends Error>(error: ErrorType): ErrorResult<never, ErrorType>
    {
        return new ErrorResult(error);
    },
} as const;
