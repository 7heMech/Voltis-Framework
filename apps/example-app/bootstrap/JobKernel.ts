import { JobKernelDefinition } from 'voltis/job';

/**
 * Userland job kernel definition.
 *
 * Placeholder until the framework's Job runtime module lands. Once it does,
 * declare job-channel exception handler mappings (and any future per-channel
 * concerns) here, mirroring how `HttpKernel` declares its middleware and
 * exception handlers.
 */
export class JobKernel extends JobKernelDefinition
{
    // TODO: declare job-channel exception handlers and other per-channel
    // concerns once the Job runtime module is built.
}
