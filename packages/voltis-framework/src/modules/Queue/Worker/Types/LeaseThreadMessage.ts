import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import type { LeaseRenewalPlan } from "@voltis/modules/Queue/Types/LeaseRenewalPlan";
import type { LeaseRenewalFailure } from "@voltis/modules/Queue/Worker/Types/LeaseRenewalFailure";
import type { ThreadDeadline } from "@voltis/modules/Queue/Worker/Types/ThreadDeadline";

/** What a lease thread is started with, as its `workerData`. */
export type LeaseThreadStart = {
    readonly kind: "voltis.queue.lease-thread";
    readonly plan: LeaseRenewalPlan;
    readonly leaseMs: number;
    readonly blockedThreadGraceMs: number;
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
 * - `close-watching-exit`: the worker has stopped while a job's code is
 *   still running, so close the connection, then watch the process exit:
 *   ask the main thread to answer, for at least `exitBudgetMs` plus the
 *   grace period and then until it next answers, and kill the process
 *   once it has not answered for the grace period.
 * - `pong`: the main thread's answer to a `ping`.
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
    | { readonly type: "close" }
    | {
        readonly type: "close-watching-exit";
        readonly jobId: string;
        readonly jobName: string;
        readonly exitBudgetMs: number;
    }
    | { readonly type: "pong" };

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
 * - `lease-lost`: the renewal changed nothing, because the job's lease had
 *   lapsed, usually while renewals were failing, or another worker has
 *   since reserved it. Either way another worker may run the job, so the
 *   main thread aborts the job's signal, which ends its attempt, and
 *   records nothing for it.
 * - `renewal-failed`: a renewal of the lease it still keeps could not reach
 *   the database, with how many have failed in a row and about how long
 *   the lease has left. It tries again at the next renewal. A renewal of a
 *   lease it no longer keeps is not reported.
 * - `closed`: it has closed its connection, and is ending, or watching the
 *   process exit. `closeFailure` is why closing failed, or `null` when it
 *   did not.
 * - `ping`: while it watches the process exit, it asks the main thread to
 *   answer with a `pong`.
 */
export type LeaseThreadRunningReport =
    | { readonly type: "lease-lost"; readonly jobId: string }
    | ({ readonly type: "renewal-failed" } & LeaseRenewalFailure)
    | { readonly type: "closed"; readonly closeFailure: string | null }
    | { readonly type: "ping" };

/** Every report a lease thread can send its worker's main thread. */
export type LeaseThreadReport = LeaseThreadStartReport | LeaseThreadRunningReport;
