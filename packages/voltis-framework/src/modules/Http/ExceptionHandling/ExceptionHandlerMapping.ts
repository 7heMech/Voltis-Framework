import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { ExceptionHandlerIndexEntry } from "@voltis/modules/ExceptionHandling/ExceptionHandlerIndex";
import type { HttpExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/HttpExceptionHandler";

/**
 * Constructor reference for a userland `HttpExceptionHandler` subclass.
 * The service container uses this to resolve the handler — via the
 * request-scoped instance store — when a matching exception is thrown.
 */
export type HttpExceptionHandlerConstructor = ServiceConstructor<HttpExceptionHandler>;

/**
 * One entry in the userland `exceptionHandlers` array declared on the
 * `HttpKernel` class in `bootstrap/HttpKernel.ts` (which extends
 * `HttpKernelDefinition`). Maps one or more exception classes to a single
 * HTTP-layer handler.
 *
 * Order between mappings does not matter — at boot the framework flattens
 * every entry into a single `ExceptionHandlerIndex` and dispatches by
 * walking the thrown exception's prototype chain. The closest registered
 * ancestor wins, so specific classes always beat their base classes
 * automatically. Each exception class can appear in at most one mapping;
 * a duplicate is rejected at construction with
 * `DuplicateExceptionMappingError`.
 *
 * Structurally identical to `ExceptionHandlerIndexEntry` parameterised
 * with the HTTP handler constructor — kept as a separate, named type so
 * userland imports a clean HTTP-specific name from `voltis/http`.
 *
 * Example:
 *
 *   {
 *       exceptions: [ExternalServiceException, TimeoutException, RateLimitException],
 *       handler: ExternalServiceExceptionHandler,
 *   }
 */
export type ExceptionHandlerMapping = ExceptionHandlerIndexEntry<HttpExceptionHandlerConstructor>;
