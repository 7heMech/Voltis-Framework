import type { Duration } from "@voltis/modules/DateTime/Duration";
import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import type { LeaseRenewalPlan } from "@voltis/modules/Queue/Types/LeaseRenewalPlan";
import type {
    JobFailureRecord,
    JobFinishRecord,
    JobRelease,
    LeaseSettlement,
    StartClaim,
} from "@voltis/modules/Queue/Types/JobSettlement";
import type { QueuedJobEnvelope } from "@voltis/modules/Queue/Types/QueuedJobEnvelope";
import type { ScheduledRunClaim } from "@voltis/modules/Queue/Scheduling/Types/ScheduledRunClaim";
import type { QueueSelection } from "@voltis/modules/Queue/Types/QueueSelection";
import type { ReservationResult } from "@voltis/modules/Queue/Types/ReservationResult";
import type { ScheduleBeginning, ScheduledRunPush } from "@voltis/modules/Queue/Types/ScheduledRunPush";

/**
 * What the queue needs from a place jobs can go. It deals in envelopes, which
 * hold data only, and has no SQL in it, so another store can implement it.
 */
export interface QueueDriver
{
    /**
     * The database connection a push can join a transaction on, or `null`
     * when a push can join none, so it waits for every transaction around it.
     */
    readonly transactionConnection: string | null;

    /**
     * Takes one job. A driver that runs jobs itself resolves once the job has
     * run.
     */
    push(envelope: QueuedJobEnvelope): Promise<void>;
}

/**
 * A driver whose jobs wait for a worker. Reservation is atomic, so any number
 * of workers can share one, and every change to a held job is fenced by its
 * lease and answers with a named outcome.
 */
export interface WorkableQueueDriver extends QueueDriver
{
    /**
     * Fails loud when the store cannot hold jobs yet. A connection failure
     * propagates as itself, for the worker to retry.
     */
    requireReady(): Promise<void>;

    /**
     * Holds the next ready job for `lease`: one that is available, and either
     * unreserved or past its lease. It counts the attempt here, so a job that
     * crashes its process cannot loop forever, and it works on any row the
     * store can hold, so one bad row can never stop a queue.
     */
    reserve(selection: QueueSelection, workerId: string, lease: Duration): Promise<ReservationResult>;

    /**
     * Claims a `runOnce` job's one start. A worker runs `handle()` only on
     * `claimed`, so this is what the run-once guarantee rests on. It claims
     * only while the lease is live: a lease that has lapsed answers
     * `lease-lost` even when no other worker has reclaimed the job yet, since
     * another worker may reclaim it at any moment, and would then fail it
     * unrun while this worker ran it.
     */
    claimStart(lease: JobLease): Promise<StartClaim>;

    /**
     * Holds the job for `duration` more from now, so no other worker
     * reclaims it while it runs. It renews only a lease that is still live:
     * a lease that has lapsed answers `lease-lost` even when no other worker
     * has reclaimed the job yet, since the moment it lapsed another worker
     * became free to reclaim it.
     */
    renewLease(lease: JobLease, duration: Duration): Promise<LeaseSettlement>;

    /**
     * What `workerId`'s lease thread needs to renew its leases without this
     * process's main thread, which a job's code may block, as plain data the
     * thread opens with the matching `LeaseRenewer`.
     */
    leaseRenewalPlan(workerId: string): LeaseRenewalPlan;

    /**
     * Moves the job to its history in one step, or removes it when no history
     * of finished jobs is kept.
     */
    finish(lease: JobLease, record: JobFinishRecord): Promise<LeaseSettlement>;

    /** Puts the job back on its queue, to run again from `availableAt`. */
    release(lease: JobLease, jobRelease: JobRelease): Promise<LeaseSettlement>;

    /** Moves the job to its history of failures in one step. */
    fail(lease: JobLease, failure: JobFailureRecord): Promise<LeaseSettlement>;

    /** Discards the job and leaves no history of it. */
    drop(lease: JobLease): Promise<LeaseSettlement>;

    /**
     * Begins a schedule entry's record, when it has none: the run it names
     * is recorded as already queued, and no job is queued, so an entry the
     * store sees for the first time never runs for the past. `already-known`
     * when the entry has a record, which is left as it is.
     */
    beginSchedule(claim: ScheduledRunClaim): Promise<ScheduleBeginning>;

    /**
     * Claims one run of a schedule entry and queues its job, as one step:
     * the claim succeeds only when the run is later than the last one
     * queued for the entry, so of any number of workers claiming a run one
     * queues it, and a claimed run always has its job. A record naming a run
     * due after the claim's `staleRecordAfter` is stale, and the claim
     * replaces it, answering `queued-over-later-record`.
     */
    pushForScheduledRun(claim: ScheduledRunClaim, envelope: QueuedJobEnvelope): Promise<ScheduledRunPush>;
}
