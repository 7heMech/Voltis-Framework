import { UnitOfWorkGateway } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkGateway";
import type { CommitOptions } from "#voltis/modules/Database/Orm/Types/CommitOptions";
import type { TransactionalOptions } from "#voltis/modules/Database/Orm/Types/TransactionalOptions";
import type { Duration } from "#voltis/modules/DateTime/Duration";
import type { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";
import { EventDispatchGateway } from "#voltis/modules/Events/EventDispatchGateway";
import type { Backoff } from "#voltis/modules/Job/Backoff";
import type { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";
import type { JobExceptionHandlerConstructor } from "#voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import type { JobContext } from "#voltis/modules/Job/JobContext";
import { JobProtocol } from "#voltis/modules/Job/JobProtocol";
import type { JobClass } from "#voltis/modules/Job/Types/JobClass";
import { QueueGateway } from "#voltis/modules/Queue/QueueGateway";
import type { QueueArguments } from "#voltis/modules/Queue/Types/QueueArguments";

/**
 * The base of a job: application-layer work that runs in the background.
 * Userland extends it through the app's `shared/Application/Jobs/Job`
 * base, typed to the plain data the job is queued with, and declares
 * `handle()`:
 *
 * ```ts
 * export class ProcessScratchpadJob extends Job<{ scratchpadId: string }>
 * {
 *     public static override timeout = Duration.ofMinutes(10);
 *
 *     public constructor(private readonly scratchpads: ScratchpadRepositoryInterface)
 *     {
 *         super();
 *     }
 *
 *     public async handle(renderer: ScratchpadRenderer): Promise<void>
 *     {
 *         const scratchpad = await this.scratchpads.findOrFail(this.payload.scratchpadId);
 *
 *         await renderer.render(scratchpad, this.context.signal);
 *     }
 * }
 * ```
 *
 * The container builds a fresh instance for each attempt, resolving the
 * constructor's dependencies and those of `handle()`; a `JobContext`
 * parameter on `handle()` receives the attempt's context. Each attempt runs
 * in a request scope of its own, with its own unit of work. The commit
 * methods below reach it through the framework rather than through an
 * injected dependency, and the class declares no constructor, since the
 * container reads only a class's own.
 *
 * Delivery is at-least-once by default: a worker can crash, or lose its
 * lease, after the work is done and before that is recorded. So a job
 * should be safe to run twice. One that cannot be declares `runOnce`.
 *
 * A job with no data is a `Job` with the payload `null`.
 */
export abstract class Job<PayloadType = null>
{
    public static readonly displayName: string = "Job";

    public static readonly [JobProtocol.JOB_BRAND]: true = true;

    /** The queue this job goes on, when the call names none. */
    public static readonly queue?: string;

    /** The queue connection this job goes on, when the call names none. */
    public static readonly connection?: string;

    /** How many attempts it gets, when the call names none. */
    public static readonly maxAttempts?: number;

    /**
     * How long one attempt may run, when the call names none. `null` means
     * no limit.
     */
    public static readonly timeout?: Duration | null;

    /** How long it waits between attempts, when the call names none. */
    public static readonly backoff?: Backoff;

    /** How long it waits before its first attempt, when the call names none. */
    public static readonly delay?: Duration;

    /**
     * What happens when its worker's lease lapses, leaving its outcome
     * unknown, when the call names none.
     */
    public static readonly onLeaseLost?: LeaseLost;

    /**
     * Whether `handle()` must start at most once, whatever happens: a
     * crash, a lost lease, a failed attempt or a drain ends the job in
     * `failed_jobs` rather than running it again. This is at most once,
     * never exactly once, since a crash just after the job's work cannot be
     * told apart from one just before. It belongs to the class because
     * whether running twice is safe depends on what the job does, and a
     * higher `maxAttempts` or `LeaseLost.Retry` beside it is refused when
     * the job is queued.
     */
    public static readonly runOnce?: boolean;

    /**
     * Optional per-job exception handler: gets first chance at this job's
     * failure, before the kernel's handlers and the framework's default.
     * Inherited by subclasses through static inheritance.
     */
    public static readonly exceptionHandler?: JobExceptionHandlerConstructor | null;

    // Assigned by JobActionInvoker straight after construction, before
    // handle() or failed() runs, so set by the time any userland method on
    // this class runs. A constructor must not read them.
    protected payload!: PayloadType;
    protected context!: JobContext;

    public abstract handle(...handleArguments: readonly unknown[]): Promise<void> | void;

    /**
     * Runs once, when the job has failed and will not be retried: its
     * attempts are used up, a handler failed it, or a worker running it
     * was lost and the job will not run again, when the worker that
     * reclaims it runs this with `JobWorkerLostError`, whose `reason` says
     * which. A job that is retried does not reach it, so put per-attempt
     * cleanup in `handle()`, using `try` and `finally`.
     *
     * It runs on a fresh instance in a request scope of its own, so nothing
     * set in `handle()` carries over, though `this.payload` and
     * `this.context` are set. A crash during it runs it again, so it must be
     * safe to run twice. A failure here is logged and changes nothing.
     */
    public async failed(_error: unknown): Promise<void>
    {
        // Nothing to clean up by default.
    }

    /**
     * Writes everything staged in this attempt's unit of work, whichever
     * repository staged it. A lone statement runs on its own, more in one
     * transaction, and inside a read-write transaction open on the writes'
     * connection, as a savepoint scope of it. It refuses, before any SQL,
     * what its plan shows it cannot write, writes inside a read-only
     * transaction open on their connection, and an `options.events` array
     * holding anything but an application event. Once the writes stand —
     * after the COMMIT of the transaction around it, inside one — the
     * callbacks queued with `afterCommit()` run, then the domain events of
     * the aggregates it wrote are released to their listeners, then the
     * events `options.events` declares are delivered: an array, or a
     * function called once the writes stand. Once the attempt's scope has
     * ended, as after its timeout, it is refused, and so it is, before any
     * SQL, from work a transaction started and did not await, once that
     * transaction has begun to settle, when the commit would write through
     * that transaction's connection, or, writing nothing, hand on callbacks
     * or events while that transaction is the innermost one the calling
     * code runs in.
     */
    protected async commit(options?: CommitOptions): Promise<void>
    {
        await UnitOfWorkGateway.commit(options);
    }

    /**
     * Runs `work` in a database transaction — on `options.connection`,
     * or the default connection — that commits when `work` returns and
     * rolls back when it throws. It writes nothing staged by itself:
     * staged writes reach the transaction through a `commit()` inside
     * `work`, which flushes them into it; a commit whose writes belong
     * to another connection is refused, unless a transaction is open on
     * that connection too, which it flushes into instead. In a
     * read-only transaction — `readOnly: true` — the server refuses
     * writes to the application's tables, so a commit whose writes
     * would go into one is refused before any SQL. `options` takes the
     * transaction options, `retries` among them, an `afterCommit`
     * callback that receives what `work` returned and runs once, after
     * the outermost COMMIT, and `events`, the application events
     * delivered behind that callback. The outermost transaction's rollback — an
     * attempt's before a retry included, never a nested call's, which
     * rolls back only its savepoint — lets go of the objects first
     * loaded through it, so the next attempt reads them afresh; an
     * object not first loaded through it — held before the attempt, or
     * loaded meanwhile by other work outside it — keeps the edits `work`
     * made to it. Once this job's scope has ended, it is refused.
     */
    protected async transactional<ResultType>(
        work: () => Promise<ResultType>,
        options?: TransactionalOptions<ResultType>
    ): Promise<ResultType>
    {
        return await UnitOfWorkGateway.transactional(work, options);
    }

    /**
     * Drops the writes staged in this attempt's unit of work, and the
     * callbacks waiting for its next commit, without writing anything; the
     * objects it loaded stay tracked. Once its scope has ended, it is
     * refused, and so it is from work a transaction or a savepoint scope
     * of it started and did not await, once the transaction has begun to
     * settle or the scope has rolled back, when it finds a write on that
     * transaction's connection to drop, or a callback while that
     * transaction is the innermost one the calling code runs in.
     */
    protected discard(): void
    {
        UnitOfWorkGateway.discard();
    }

    /**
     * Queues `callback` to run once the next `commit()` stands — after
     * the real COMMIT when a transaction surrounds that commit. Queued
     * inside a transaction, it belongs to that transaction: a rollback
     * of the work that queued it, before a commit takes it, drops it,
     * and so does the transaction's COMMIT, with a warning, when no
     * commit inside took it, so a later commit never runs it. Refused
     * once the attempt's scope has ended, and from work a transaction or a
     * savepoint scope of it started and did not await, once the
     * transaction has begun to settle or the scope has rolled back, when
     * that transaction is the innermost one the calling code runs in.
     */
    protected afterCommit(callback: () => void | Promise<void>): void
    {
        UnitOfWorkGateway.afterCommit(callback);
    }

    /**
     * Drops the identity map, so a loop over a large table holds only the
     * batch it is on: a row read again builds a new object, and an object
     * the loop keeps still commits as an UPDATE when staged again, though
     * never in a commit that writes its row through the new object too.
     * Refused while writes are staged — `commit()` or `discard()` them
     * first. Once the attempt's scope has ended, it is refused.
     */
    protected clear(): void
    {
        UnitOfWorkGateway.clear();
    }

    /**
     * Delivers `event` to its listeners now, resolving once every one
     * has run: the first to fail stops the dispatch, and its error is
     * rethrown. A domain event is refused, since the commit that writes
     * its aggregate releases it.
     */
    protected async dispatch(event: DispatchableEvent): Promise<void>
    {
        await EventDispatchGateway.dispatch(event);
    }

    /**
     * Queues `job`, with `payload`, the plain data it reads as
     * `this.payload`, and `options` over what the job class and
     * `config/queue.ts` declare. A worker runs it in the background. On a
     * sync connection it runs in this process instead: before this resolves,
     * throwing if it fails, or at the COMMIT of a transaction around the
     * call. A job exists only if every transaction around the call stands:
     * it goes in with a transaction it can join, and otherwise waits for the
     * COMMIT, so a rollback drops it. It is refused while a
     * `beginTransaction()` handle is open in the request, from work a
     * transaction left running once that transaction has settled, and from
     * work that outlives its request. With no application booted, as in a
     * unit test, nothing is queued and nothing is checked.
     */
    protected async queue<PayloadType>(
        job: JobClass<PayloadType>,
        ...queueArguments: QueueArguments<PayloadType>
    ): Promise<void>
    {
        await QueueGateway.push(job, ...queueArguments);
    }
}
