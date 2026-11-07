/**
 * A worker's hold on one job. Every change a worker makes to its job is fenced
 * by this, so a worker whose lease lapsed and whose job was reclaimed changes
 * nothing.
 */
export type JobLease = {
    readonly jobId: string;
    readonly workerId: string;
};
