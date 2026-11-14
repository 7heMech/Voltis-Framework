import { JobKernelDefinition } from 'voltis/job';

/**
 * Userland job kernel definition: where job-channel concerns are declared,
 * mirroring how `HttpKernel` declares its middleware and exception handlers.
 */
export class JobKernel extends JobKernelDefinition
{
    // Declare job-channel exception handlers here, on `exceptionHandlers`:
    // they run for every job and queued listener, after a job's own handler
    // and before the framework's default, which retries until the job's
    // attempts are used, then fails it.
}
