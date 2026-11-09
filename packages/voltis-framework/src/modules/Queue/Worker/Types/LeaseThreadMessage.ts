import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import type { LeaseRenewalPlan } from "@voltis/modules/Queue/Types/LeaseRenewalPlan";

/** What a lease thread is started with, as its `workerData`. */
export type LeaseThreadStart = {
    readonly kind: "voltis.queue.lease-thread";
    readonly plan: LeaseRenewalPlan;
    readonly leaseMs: number;
};

/**
 * What a worker's main thread tells its lease thread:
 *
 * - `renew`: keep this job's lease from now on. `deadlineInMs` is the time
 *   the attempt may still run, or `null` for no limit.
 * - `replace-deadline`: give the job whose lease is being kept a new
 *   deadline, measured from now, as before its `failed()` hook. The thread
 *   ignores it when it no longer keeps that job's lease.
 * - `stop`: the job has settled, so stop renewing its lease.
 * - `close`: the worker has stopped, so close the connection and end.
 */
export type LeaseThreadInstruction =
    | {
        readonly type: "renew";
        readonly lease: JobLease;
        readonly jobName: string;
        readonly deadlineInMs: number | null;
    }
    | { readonly type: "replace-deadline"; readonly jobId: string; readonly deadlineInMs: number | null }
    | { readonly type: "stop"; readonly jobId: string }
    | { readonly type: "close" };

/**
 * What a lease thread tells its worker's main thread first, and only once:
 *
 * - `ready`: its connection is open, and it can renew.
 * - `start-failed`: it could not open its connection, and has ended.
 */
export type LeaseThreadStartReport =
    | { readonly type: "ready" }
    | { readonly type: "start-failed"; readonly reason: string };

/**
 * What a lease thread tells its worker's main thread once it is ready:
 *
 * - `lease-lost`: the job is no longer reserved by this worker, so the
 *   renewal changed nothing. Usually its lease ran out while renewals were
 *   failing, and another worker has since reserved it. The main thread
 *   aborts the job's signal, which ends its attempt, and records nothing
 *   for it.
 * - `renewal-failed`: a renewal could not reach the database. It tries again
 *   at the next renewal.
 * - `closed`: it has closed its connection, and is ending. `closeFailure` is
 *   why closing failed, or `null` when it did not.
 */
export type LeaseThreadRunningReport =
    | { readonly type: "lease-lost"; readonly jobId: string }
    | { readonly type: "renewal-failed"; readonly jobId: string; readonly reason: string }
    | { readonly type: "closed"; readonly closeFailure: string | null };

/** Every report a lease thread can send its worker's main thread. */
export type LeaseThreadReport = LeaseThreadStartReport | LeaseThreadRunningReport;
