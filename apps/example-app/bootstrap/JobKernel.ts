import { JobKernelDefinition } from 'voltis/job';
import type { JobExceptionHandlerMapping } from 'voltis/job';

import { UnsupportedCalendarProviderException } from '@modules/Calendar/Application/Exceptions/UnsupportedCalendarProviderException';
import { UnsupportedCalendarProviderJobExceptionHandler } from '@modules/Calendar/Application/Jobs/Exceptions/UnsupportedCalendarProviderJobExceptionHandler';

/**
 * Userland job kernel definition: where job-channel concerns are declared,
 * mirroring how `HttpKernel` declares its middleware and exception handlers.
 */
export class JobKernel extends JobKernelDefinition
{
    /**
     * Exception handlers for every job and queued listener, matched by the
     * closest registered ancestor of what a job throws. A job's own handler
     * (its static `exceptionHandler`) runs before these, and the framework's
     * default runs after them: it retries until the job's attempts are used,
     * then fails the job.
     */
    protected override readonly exceptionHandlers: readonly JobExceptionHandlerMapping[] = [
        {
            exceptions: [UnsupportedCalendarProviderException],
            handler: UnsupportedCalendarProviderJobExceptionHandler,
        },
    ];
}
