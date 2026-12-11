import type { JobLease } from "#voltis/modules/Queue/Types/JobLease";
import type { LeaseSettlement } from "#voltis/modules/Queue/Types/JobSettlement";

/**
 * Renews leases from a worker's lease thread, where neither the app nor its
 * container exists, so each driver opens what it needs from its
 * `LeaseRenewalPlan` alone.
 */
export interface LeaseRenewer
{
    /**
     * Opens what renewing needs, so a thread that cannot reach its store says
     * so before its worker takes a job.
     */
    open(): Promise<void>;

    /**
     * Extends the job's lease to a full lease from now. `lease-lost` means
     * the lease had lapsed, or the job is no longer reserved by this
     * worker, so nothing was changed.
     */
    renew(lease: JobLease): Promise<LeaseSettlement>;

    /**
     * Releases what `open()` and `renew()` opened, once the worker closes its
     * thread. A second call does nothing. A rejection does not stop the
     * thread ending: it is reported to the worker, which logs it.
     */
    close(): Promise<void>;
}
