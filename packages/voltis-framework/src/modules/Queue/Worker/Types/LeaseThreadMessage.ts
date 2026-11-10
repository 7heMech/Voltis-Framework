import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import type { LeaseRenewalPlan } from "@voltis/modules/Queue/Types/LeaseRenewalPlan";
import type { ThreadDeadline } from "@voltis/modules/Queue/Worker/Types/ThreadDeadline";

/** What a lease thread is started with, as its `workerData`. */
export type LeaseThreadStart = {
    readonly kind: "voltis.queue.lease-thread";
    readonly plan: LeaseRenewalPlan;
    readonly leaseMs: number;
};

/**
 * What a worker's main thread tells its lease thread:
 *
 * - `renew`: keep this job's lease from now on, under `deadline`, or under
 *   no deadline when it is `null`.
 * - `replace-deadline`: give the job whose lease is being kept a new
 *   deadline, as the worker moves from one stretch of a job to the next
 *   (its attempt, its `failed()` hook, settling it). The thread ignores it
 *   when it no longer keeps that job's lease.
 * - `stop`: the job has settled, so stop renewing its lease.
 * - `arm-deadline`: enforce a deadline while no lease is kept, as while
 *   the worker waits for a settled job's leftover code to stop.
 * - `cancel-deadline`: that wait is over.
 * - `close`: the worker has stopped, so close the connection and end.
 */
export type LeaseThreadInstruction =
    | {
        readonly type: "renew";
        readonly lease: JobLease;
        readonly jobName: string;
        readonly deadline: ThreadDeadline | null;
    }
    | { readonly type: "replace-deadline"; readonly jobId: string; readonly deadline: ThreadDeadline | null }
    | { readonly type: "stop"; readonly jobId: string }
    | {
        readonly type: "arm-deadline";
        readonly jobId: string;
        readonly jobName: string;
        readonly deadline: ThreadDeadline;
    }
    | { readonly type: "cancel-deadline"; readonly jobId: string }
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
