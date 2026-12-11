import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import type { ExceptionHandlerIndexEntry } from "#voltis/modules/ExceptionHandling/ExceptionHandlerIndex";
import type { JobExceptionHandler } from "#voltis/modules/Job/ExceptionHandling/JobExceptionHandler";

/**
 * Constructor reference for a userland `JobExceptionHandler` subclass,
 * resolved through the service container, with the attempt's scoped store,
 * when a matching exception is thrown.
 */
export type JobExceptionHandlerConstructor = ServiceConstructor<JobExceptionHandler>;

/**
 * One entry in the `exceptionHandlers` array declared on the userland
 * `JobKernel` class. Maps one or more exception classes to a single
 * job-channel handler.
 *
 * Dispatch semantics are shared with every channel via
 * `ExceptionHandlerIndex`: prototype-chain matching, closest ancestor
 * wins, registration order irrelevant, duplicates rejected at boot.
 */
export type JobExceptionHandlerMapping = ExceptionHandlerIndexEntry<JobExceptionHandlerConstructor>;
