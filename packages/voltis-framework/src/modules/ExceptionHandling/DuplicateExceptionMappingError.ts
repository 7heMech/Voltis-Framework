/**
 * Thrown by `ExceptionHandlerIndex` when the same exception class is
 * registered to more than one handler in the same mapping array. Each
 * exception class can be mapped to at most one handler — the dispatch
 * algorithm walks the thrown exception's prototype chain, so any
 * duplicate would create an unresolvable ambiguity. We surface this loudly
 * during index construction (boot time) so the misconfiguration is caught
 * long before any work is dispatched.
 *
 * Channel-agnostic: thrown for HTTP today, will be thrown for any future
 * channel (jobs, queues, CLI commands) that reuses the index. The error
 * message is intentionally generic — it does not reference a specific
 * userland file path because the index does not know which channel
 * triggered it.
 *
 * Internal — not exported from any `main.ts`. Userland code never throws
 * or catches this directly.
 */
export class DuplicateExceptionMappingError extends Error
{
    public readonly exceptionName: string;
    public readonly existingHandlerName: string;
    public readonly conflictingHandlerName: string;

    public constructor(
        exceptionName: string,
        existingHandlerName: string,
        conflictingHandlerName: string
    )
    {
        super(
            `Exception class '${exceptionName}' is already registered to handler '${existingHandlerName}', ` +
            `but a later mapping registers the same exception class to '${conflictingHandlerName}'. ` +
            `Each exception class can be mapped to at most one handler. ` +
            `Remove the duplicate entry from the exception handler mapping array.`
        );
        this.name = "DuplicateExceptionMappingError";
        this.exceptionName = exceptionName;
        this.existingHandlerName = existingHandlerName;
        this.conflictingHandlerName = conflictingHandlerName;
    }
}
