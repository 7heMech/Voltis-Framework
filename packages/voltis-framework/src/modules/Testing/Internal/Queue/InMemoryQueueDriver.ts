import { Clock } from "@voltis/modules/DateTime/Clock";
import type { Duration } from "@voltis/modules/DateTime/Duration";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { JobRowReader } from "@voltis/modules/Queue/Drivers/Database/JobRowReader";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import type { WorkableQueueDriver } from "@voltis/modules/Queue/Drivers/QueueDriver";
import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import type {
    JobFailureRecord,
    JobFinishRecord,
    JobRelease,
    LeaseSettlement,
    StartClaim,
} from "@voltis/modules/Queue/Types/JobSettlement";
import type { LeaseRenewalPlan } from "@voltis/modules/Queue/Types/LeaseRenewalPlan";
import type { QueuedJobEnvelope } from "@voltis/modules/Queue/Types/QueuedJobEnvelope";
import type { QueueSelection } from "@voltis/modules/Queue/Types/QueueSelection";
import type { ReservationResult } from "@voltis/modules/Queue/Types/ReservationResult";
import type { ScheduledRunClaim } from "@voltis/modules/Queue/Scheduling/Types/ScheduledRunClaim";
import type { ScheduleBeginning, ScheduledRunPush } from "@voltis/modules/Queue/Types/ScheduledRunPush";

/** The driver's verbs a test can count, or make fail. */
export type InMemoryQueueVerb =
    | "push"
    | "requireReady"
    | "reserve"
    | "claimStart"
    | "renewLease"
    | "finish"
    | "release"
    | "fail"
    | "drop"
    | "beginSchedule"
    | "pushForScheduledRun";

/** One job waiting or held, as the driver keeps it. */
export type InMemoryQueuedJob = {
    readonly envelope: QueuedJobEnvelope;
    readonly reservedBy: string | null;
    readonly reservedUntil: Instant | null;
    readonly hasStarted: boolean;
    readonly waitMs: number | null;
    readonly lastError: string | null;
};

/** A job that finished, as a history of finished jobs would keep it. */
export type InMemoryFinishedJob = {
    readonly envelope: QueuedJobEnvelope;
    readonly durationMs: number;
    readonly waitMs: number;
    readonly finishedAt: Instant;
};

/** A job that failed, as a history of failures would keep it. */
export type InMemoryFailedJob = {
    readonly envelope: QueuedJobEnvelope;
    readonly failure: JobFailureRecord;
    readonly waitMs: number;
    readonly failedAt: Instant;
};

export type InMemoryQueueDriverOptions = {
    /** The connection a push could join a transaction on; `null` (the default) joins none. */
    readonly transactionConnection?: string | null;

    /** Whether finished jobs are kept, as `finishedJobs.enabled`; `true` by default. */
    readonly keepsFinishedJobs?: boolean;

    /**
     * What `leaseRenewalPlan()` answers. A memory store has nothing a lease
     * thread could open, so a suite that starts a worker supplies a plan
     * for the thread it fakes; without one, asking for a plan throws.
     */
    readonly leaseRenewalPlan?: (workerId: string) => LeaseRenewalPlan;
};

/** A failure a test has set a verb to throw, and how many more times. */
type InjectedFailure = {
    readonly error: Error;
    remaining: number;
};

/** A job as the driver changes it. */
type StoredJob = {
    envelope: QueuedJobEnvelope;
    reservedBy: string | null;
    reservedUntil: Instant | null;
    hasStarted: boolean;
    waitMs: number | null;
    lastError: string | null;
    invalidProblem: string | null;
};

/**
 * A `WorkableQueueDriver` held in memory, for suites that need a queue a
 * worker can take jobs from without a database. It keeps the contract the
 * database driver keeps, which `QueueDriverContract` proves against both:
 * reservation oldest first, attempts counted at the reservation, leases
 * read against the framework clock (so `Clock.freeze()` and `Clock.travel()`
 * move them), every change to a held job fenced by its lease, and the
 * dispositions a reclaimed job is given.
 *
 * Beside the contract, a test can read what the store holds, count each
 * verb's calls, make a verb fail for a number of calls (an outage), and mark
 * a job's row invalid, as a person editing it by hand would make it.
 */
export class InMemoryQueueDriver implements WorkableQueueDriver
{
    public static readonly displayName: string = "InMemoryQueueDriver";

    public readonly transactionConnection: string | null;

    private readonly keepsFinishedJobs: boolean;
    private readonly renewalPlanFor: ((workerId: string) => LeaseRenewalPlan) | null;
    private readonly storedJobs: StoredJob[] = [];
    private readonly finished: InMemoryFinishedJob[] = [];
    private readonly failed: InMemoryFailedJob[] = [];
    private readonly lastRunDueAtByTask = new Map<string, Instant>();
    private readonly callCounts = new Map<InMemoryQueueVerb, number>();
    private readonly injectedFailures = new Map<InMemoryQueueVerb, InjectedFailure>();
    private readinessFailure: Error | null = null;

    public constructor(options: InMemoryQueueDriverOptions = {})
    {
        this.transactionConnection = options.transactionConnection ?? null;
        this.keepsFinishedJobs = options.keepsFinishedJobs ?? true;
        this.renewalPlanFor = options.leaseRenewalPlan ?? null;
    }

    public async push(envelope: QueuedJobEnvelope): Promise<void>
    {
        this.enter("push");
        this.store(envelope);
    }

    public async requireReady(): Promise<void>
    {
        this.enter("requireReady");

        if (this.readinessFailure !== null)
        {
            throw this.readinessFailure;
        }
    }

    public async reserve(selection: QueueSelection, workerId: string, lease: Duration): Promise<ReservationResult>
    {
        this.enter("reserve");

        const now = Clock.now();
        const picked = this.oldestReady(selection, now);

        if (picked === null)
        {
            return { outcome: "none" };
        }

        const previousOwner = picked.reservedBy;

        picked.envelope = {
            ...picked.envelope,
            attempts: Math.min(picked.envelope.attempts, QueueValueDomain.MAXIMUM_ATTEMPTS) + 1,
        };
        picked.reservedBy = workerId;
        picked.reservedUntil = now.plus(lease);
        picked.waitMs ??= Math.max(0, now.toEpochMilliseconds() - picked.envelope.availableAt.toEpochMilliseconds());

        const jobLease: JobLease = { jobId: picked.envelope.id, workerId: workerId };

        if (picked.invalidProblem !== null)
        {
            return { outcome: "invalid", lease: jobLease, problem: picked.invalidProblem };
        }

        return {
            outcome: "reserved",
            reservation: {
                lease: jobLease,
                envelope: picked.envelope,
                previousOwner: previousOwner,
                waitMs: picked.waitMs,
                lastError: picked.lastError,
                hasStarted: picked.hasStarted,
                disposition: JobRowReader.dispositionOf(picked.envelope, previousOwner !== null, picked.hasStarted),
            },
        };
    }

    public async claimStart(lease: JobLease): Promise<StartClaim>
    {
        this.enter("claimStart");

        const held = this.liveLeaseHeldBy(lease);

        if (held === null || held.hasStarted)
        {
            return "lease-lost";
        }

        held.hasStarted = true;

        return "claimed";
    }

    public async renewLease(lease: JobLease, duration: Duration): Promise<LeaseSettlement>
    {
        this.enter("renewLease");

        const held = this.liveLeaseHeldBy(lease);

        if (held === null)
        {
            return "lease-lost";
        }

        held.reservedUntil = Clock.now().plus(duration);

        return "settled";
    }

    public leaseRenewalPlan(workerId: string): LeaseRenewalPlan
    {
        if (this.renewalPlanFor === null)
        {
            throw new Error(
                "InMemoryQueueDriver has no lease renewal plan: a memory store has nothing a lease thread could " +
                "open. Pass `leaseRenewalPlan` for the thread the suite fakes."
            );
        }

        return this.renewalPlanFor(workerId);
    }

    public async finish(lease: JobLease, record: JobFinishRecord): Promise<LeaseSettlement>
    {
        this.enter("finish");

        const held = this.takeHeld(lease);

        if (held === null)
        {
            return "lease-lost";
        }

        if (this.keepsFinishedJobs)
        {
            this.finished.push({
                envelope: held.envelope,
                durationMs: record.durationMs,
                waitMs: held.waitMs ?? 0,
                finishedAt: Clock.now(),
            });
        }

        return "settled";
    }

    public async release(lease: JobLease, jobRelease: JobRelease): Promise<LeaseSettlement>
    {
        this.enter("release");

        const held = this.heldBy(lease);

        if (held === null)
        {
            return "lease-lost";
        }

        held.reservedBy = null;
        held.reservedUntil = null;
        held.lastError = jobRelease.lastError;
        held.envelope = {
            ...held.envelope,
            availableAt: jobRelease.availableAt,
            attempts: jobRelease.countAttempt ? held.envelope.attempts : held.envelope.attempts - 1,
        };

        return "settled";
    }

    public async fail(lease: JobLease, failure: JobFailureRecord): Promise<LeaseSettlement>
    {
        this.enter("fail");

        const held = this.takeHeld(lease);

        if (held === null)
        {
            return "lease-lost";
        }

        const envelope = failure.countAttempt ? held.envelope : { ...held.envelope, attempts: held.envelope.attempts - 1 };

        this.failed.push({ envelope: envelope, failure: failure, waitMs: held.waitMs ?? 0, failedAt: Clock.now() });

        return "settled";
    }

    public async drop(lease: JobLease): Promise<LeaseSettlement>
    {
        this.enter("drop");

        return this.takeHeld(lease) === null ? "lease-lost" : "settled";
    }

    public async beginSchedule(claim: ScheduledRunClaim): Promise<ScheduleBeginning>
    {
        this.enter("beginSchedule");

        if (this.lastRunDueAtByTask.has(claim.taskKey))
        {
            return "already-known";
        }

        this.lastRunDueAtByTask.set(claim.taskKey, claim.dueAt);

        return "begun";
    }

    public async pushForScheduledRun(claim: ScheduledRunClaim, envelope: QueuedJobEnvelope): Promise<ScheduledRunPush>
    {
        this.enter("pushForScheduledRun");

        const lastRunDueAt = this.lastRunDueAtByTask.get(claim.taskKey);
        const isRecordStale = lastRunDueAt !== undefined && lastRunDueAt.isAfter(claim.staleRecordAfter);

        // As the database driver's upsert: only a run later than the last
        // one queued is claimed, unless the record is stale.
        if (lastRunDueAt !== undefined && lastRunDueAt.isBefore(claim.dueAt) === false && isRecordStale === false)
        {
            return "already-queued";
        }

        this.lastRunDueAtByTask.set(claim.taskKey, claim.dueAt);
        this.store(envelope);

        return isRecordStale ? "queued-over-later-record" : "queued";
    }

    /** The jobs waiting or held, oldest first. */
    public jobs(): readonly InMemoryQueuedJob[]
    {
        return this.ordered(this.storedJobs).map((stored): InMemoryQueuedJob => ({
            envelope: stored.envelope,
            reservedBy: stored.reservedBy,
            reservedUntil: stored.reservedUntil,
            hasStarted: stored.hasStarted,
            waitMs: stored.waitMs,
            lastError: stored.lastError,
        }));
    }

    public finishedJobs(): readonly InMemoryFinishedJob[]
    {
        return [...this.finished];
    }

    public failedJobs(): readonly InMemoryFailedJob[]
    {
        return [...this.failed];
    }

    /** When the last run queued for `taskKey` was due, or `null` when the entry has no record. */
    public lastRunDueAt(taskKey: string): Instant | null
    {
        return this.lastRunDueAtByTask.get(taskKey) ?? null;
    }

    /** How many times `verb` has been called, failed calls included. */
    public callsOf(verb: InMemoryQueueVerb): number
    {
        return this.callCounts.get(verb) ?? 0;
    }

    /**
     * Makes the next `times` calls of `verb` throw `error` before they change
     * anything, as a store that cannot be reached does. `Infinity` keeps it
     * failing until {@link stopFailing}.
     */
    public failNext(verb: InMemoryQueueVerb, error: Error, times: number = 1): void
    {
        this.injectedFailures.set(verb, { error: error, remaining: times });
    }

    public stopFailing(verb: InMemoryQueueVerb): void
    {
        this.injectedFailures.delete(verb);
    }

    /** Makes `requireReady()` throw `error`, or pass again with `null`. */
    public setReadinessFailure(error: Error | null): void
    {
        this.readinessFailure = error;
    }

    /**
     * Marks a stored job's row as one whose columns are outside their
     * domains, so its next reservation answers `invalid`, naming `problem`.
     */
    public markInvalid(jobId: string, problem: string): void
    {
        const stored = this.storedJobs.find((candidate) => candidate.envelope.id === jobId);

        if (stored === undefined)
        {
            throw new Error(`InMemoryQueueDriver holds no job '${jobId}' to mark invalid.`);
        }

        stored.invalidProblem = problem;
    }

    private enter(verb: InMemoryQueueVerb): void
    {
        this.callCounts.set(verb, this.callsOf(verb) + 1);

        const injected = this.injectedFailures.get(verb);

        if (injected === undefined)
        {
            return;
        }

        injected.remaining -= 1;

        if (injected.remaining <= 0)
        {
            this.injectedFailures.delete(verb);
        }

        throw injected.error;
    }

    /** Refuses an id already stored, as the database driver's primary key does. */
    private store(envelope: QueuedJobEnvelope): void
    {
        if (this.storedJobs.some((stored) => stored.envelope.id === envelope.id))
        {
            throw new Error(`InMemoryQueueDriver already holds a job with the id '${envelope.id}'.`);
        }

        this.storedJobs.push({
            envelope: envelope,
            reservedBy: null,
            reservedUntil: null,
            hasStarted: false,
            waitMs: null,
            lastError: null,
            invalidProblem: null,
        });
    }

    /** As the database driver: available now, and unreserved or past its lease, oldest first. */
    private oldestReady(selection: QueueSelection, now: Instant): StoredJob | null
    {
        const ready = this.ordered(this.storedJobs.filter((stored) =>
            stored.envelope.availableAt.isAfter(now) === false
            && (stored.reservedUntil === null || stored.reservedUntil.isAfter(now) === false)
        ));

        if (selection.kind === "every-queue")
        {
            return ready[0] ?? null;
        }

        for (const queueName of selection.queues)
        {
            const fromQueue = ready.find((stored) => stored.envelope.queue === queueName);

            if (fromQueue !== undefined)
            {
                return fromQueue;
            }
        }

        return null;
    }

    /** By `availableAt`, then by the time-ordered id. */
    private ordered(storedJobs: readonly StoredJob[]): StoredJob[]
    {
        return [...storedJobs].sort((first, second) =>
            Instant.compare(first.envelope.availableAt, second.envelope.availableAt)
            || (first.envelope.id < second.envelope.id ? -1 : first.envelope.id > second.envelope.id ? 1 : 0)
        );
    }

    private heldBy(lease: JobLease): StoredJob | null
    {
        return this.storedJobs.find((stored) =>
            stored.envelope.id === lease.jobId && stored.reservedBy === lease.workerId
        ) ?? null;
    }

    /** The job `lease` holds while its lease is live, as `claimStart()` and `renewLease()` require. */
    private liveLeaseHeldBy(lease: JobLease): StoredJob | null
    {
        const held = this.heldBy(lease);
        const now = Clock.now();

        return held !== null && held.reservedUntil !== null && held.reservedUntil.isAfter(now) ? held : null;
    }

    /** Removes the job `lease` holds, and answers it, or `null` when the lease holds none. */
    private takeHeld(lease: JobLease): StoredJob | null
    {
        const held = this.heldBy(lease);

        if (held !== null)
        {
            this.storedJobs.splice(this.storedJobs.indexOf(held), 1);
        }

        return held;
    }
}
