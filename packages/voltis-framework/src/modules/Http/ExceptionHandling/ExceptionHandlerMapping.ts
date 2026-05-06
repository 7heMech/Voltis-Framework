import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { ExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandler";

/**
 * Constructor reference for a userland `ExceptionHandler` subclass. The
 * service container uses this to resolve the handler — via the request-scoped
 * instance store — when a matching exception is thrown.
 */
export type ExceptionHandlerConstructor = ServiceConstructor<ExceptionHandler>;

/**
 * Constructor reference for an exception class. We accept a permissive
 * signature here because exception classes vary in their constructor shape
 * (some take a message, some take an errors map, some take a retryAfter, etc.)
 * — but they all sit on a prototype chain, which is the only structural
 * property the resolver depends on at runtime. Exported for internal use by
 * the resolver index; not re-exported from `Http/main.ts`.
 */
export type ExceptionConstructor = new (...args: never[]) => unknown;

/**
 * One entry in the userland `exceptionHandlers` array exported from
 * `bootstrap/Kernel.ts`. Maps one or more exception classes to a single
 * handler. Order between mappings does not matter — at boot the framework
 * flattens every entry into a single `Map<ExceptionConstructor, HandlerConstructor>`
 * and dispatches by walking the thrown exception's prototype chain. The closest
 * registered ancestor wins, so specific classes always beat their base classes
 * automatically. Each exception class can appear in at most one mapping; a
 * duplicate is rejected at construction with `DuplicateExceptionMappingError`.
 *
 * Example:
 *
 *   {
 *       exceptions: [ExternalServiceException, TimeoutException, RateLimitException],
 *       handler: ExternalServiceExceptionHandler,
 *   }
 */
export type ExceptionHandlerMapping = {
    readonly exceptions: ReadonlyArray<ExceptionConstructor>;
    readonly handler: ExceptionHandlerConstructor;
};
