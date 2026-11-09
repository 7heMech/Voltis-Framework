import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import { InvalidJobClassError } from "@voltis/modules/Job/Errors/InvalidJobClassError";
import { JobProtocol } from "@voltis/modules/Job/JobProtocol";
import type { JobClass } from "@voltis/modules/Job/Types/JobClass";

/**
 * The checks a class passes before it runs as a job, at the push and again
 * at the run, since the class a worker loads comes from a key on a row.
 */
export class JobClassGuard
{
    public static readonly displayName: string = "JobClassGuard";

    /**
     * Refuses anything that does not carry the job brand, and a class bound
     * as a singleton or request-scoped, whose one instance could not hold
     * each attempt's payload and context.
     */
    public static requireRunnable(serviceContainer: ServiceContainer, candidate: unknown, jobName: string): JobClass
    {
        if (JobProtocol.isJobClass(candidate) === false)
        {
            throw new InvalidJobClassError(jobName, "not-a-job", "job");
        }

        const jobClass = candidate as JobClass;
        const lifetime = serviceContainer.findRegisteredLifetime(jobClass);

        if (lifetime !== null && lifetime !== Lifetime.TRANSIENT)
        {
            throw new InvalidJobClassError(jobName, "not-transient", "job");
        }

        return jobClass;
    }
}
