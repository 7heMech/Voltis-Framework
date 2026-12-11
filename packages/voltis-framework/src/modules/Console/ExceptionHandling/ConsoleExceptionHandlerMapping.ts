import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import type { ConsoleExceptionHandler } from "#voltis/modules/Console/ExceptionHandling/ConsoleExceptionHandler";
import type { ExceptionHandlerIndexEntry } from "#voltis/modules/ExceptionHandling/ExceptionHandlerIndex";

/**
 * Constructor reference for a userland `ConsoleExceptionHandler`
 * subclass; resolved through the service container (with the
 * per-invocation scoped store) when a matching exception is thrown.
 */
export type ConsoleExceptionHandlerConstructor = ServiceConstructor<ConsoleExceptionHandler>;

/**
 * One entry in the `exceptionHandlers` array declared on the userland
 * `ConsoleKernel` class. Maps one or more exception classes to a
 * single console-channel handler.
 *
 * Dispatch semantics are shared with every channel via
 * `ExceptionHandlerIndex`: prototype-chain matching, closest ancestor
 * wins, registration order irrelevant, duplicates rejected at boot.
 */
export type ConsoleExceptionHandlerMapping = ExceptionHandlerIndexEntry<ConsoleExceptionHandlerConstructor>;
