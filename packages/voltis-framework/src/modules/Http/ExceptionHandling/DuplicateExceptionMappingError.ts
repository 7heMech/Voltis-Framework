/**
 * Thrown at boot when the same exception class is registered to more than one
 * handler in the `exceptionHandlers` array. Each exception class can be mapped
 * to at most one handler — the framework dispatches by walking the thrown
 * exception's prototype chain, so any duplicate would create an unresolvable
 * ambiguity. We surface this loudly during `HttpKernel` construction so the
 * misconfiguration is caught long before any request is served.
 *
 * Internal — not exported from `Http/main.ts`. Userland code never throws or
 * catches this directly.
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
            `Remove the duplicate entry from your bootstrap/Kernel.ts exceptionHandlers array.`
        );
        this.name = "DuplicateExceptionMappingError";
        this.exceptionName = exceptionName;
        this.existingHandlerName = existingHandlerName;
        this.conflictingHandlerName = conflictingHandlerName;
    }
}
