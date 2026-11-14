// Composed over `queue-live-app` as `bootstrap/JobKernel.ts`.
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { JobKernelDefinition } from "@voltis/modules/Job/JobKernelDefinition";
import { QueryFailureJobExceptionHandler } from "../modules/Probe/Application/Jobs/Exceptions/QueryFailureJobExceptionHandler";

/**
 * The application's job kernel: a statement the database refused, in any
 * job the framework's own included, is reported by the application's
 * handler before the framework's default decides it.
 */
export class JobKernel extends JobKernelDefinition
{
    protected override readonly exceptionHandlers = [
        { exceptions: [QueryExecutionError], handler: QueryFailureJobExceptionHandler },
    ];
}
