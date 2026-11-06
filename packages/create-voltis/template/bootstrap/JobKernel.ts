import { JobKernelDefinition } from 'voltis/job';

/**
 * Userland job kernel definition: where job-channel concerns are declared,
 * mirroring how `HttpKernel` declares its middleware and exception handlers.
 */
export class JobKernel extends JobKernelDefinition
{
    // Declare job-channel exception handlers here, on `exceptionHandlers`.
}
