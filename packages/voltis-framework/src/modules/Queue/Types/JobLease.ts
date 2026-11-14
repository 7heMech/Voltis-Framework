/**
 * A worker's hold on one job. Every change a worker makes to its job is fenced
 * by this, so a worker whose lease lapsed and whose job was reclaimed changes
 * nothing. Claiming a `runOnce` job's start and renewing the lease also need
 * the lease to be live; settling the job needs only that it is still reserved
 * by this worker, since recording an outcome no other worker has started on
 * spares the job a run it does not need.
 */
export type JobLease = {
    readonly jobId: string;
    readonly workerId: string;
};
