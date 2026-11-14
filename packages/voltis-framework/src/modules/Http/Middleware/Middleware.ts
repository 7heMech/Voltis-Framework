import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { MiddlewareContract } from "@voltis/modules/Http/Middleware/Contracts/MiddlewareContract";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { UnitOfWorkGateway } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkGateway";
import type { CommitOptions } from "@voltis/modules/Database/Orm/Types/CommitOptions";
import type { TransactionalOptions } from "@voltis/modules/Database/Orm/Types/TransactionalOptions";
import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";
import { EventDispatchGateway } from "@voltis/modules/Events/EventDispatchGateway";
import type { JobClass } from "@voltis/modules/Job/Types/JobClass";
import { QueueGateway } from "@voltis/modules/Queue/QueueGateway";
import type { QueueArguments } from "@voltis/modules/Queue/Types/QueueArguments";
import type {
    BoundMiddlewareReference,
    MiddlewareClass,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";

// Drops the first element of a tuple type.
type DropFirst<Tuple extends readonly unknown[]> =
    Tuple extends readonly [unknown, ...infer Rest] ? Rest : never;

// Extracts the params beyond (context, next) from a middleware's handle() signature.
// Parameters with default values appear as optional in the resulting tuple, so
// Middleware.with() does not require them when the subclass provides defaults.
type MiddlewareParams<MiddlewareType extends Middleware> =
    DropFirst<DropFirst<Parameters<MiddlewareType['handle']>>>;

export abstract class Middleware implements MiddlewareContract
{
    // The rest parameter allows concrete subclasses to declare typed extra params
    // (required or with defaults) without a TypeScript override error. The runner
    // always calls handle(context, next) — params are spread in by MiddlewareResolver
    // when a BoundMiddlewareReference produced by with() is dispatched.
    public abstract handle(
        context: Context,
        next: MiddlewareNext,
        ...params: unknown[]
    ): HttpResponse | Promise<HttpResponse>;

    // Creates a BoundMiddlewareReference that carries this class + the given params.
    // TypeScript infers the allowed param types from the concrete subclass's handle()
    // signature (everything after context and next). Params with default values in
    // handle() appear as optional here, so with() does not need to be called for them.
    //
    // Usage:
    //   ThrottleMiddleware.with(60, '1m')   — both required params supplied
    //   ThrottleMiddleware.with(60)         — second param uses its default
    //   SessionMiddleware                   — no params, with() is never needed
    public static with<MiddlewareType extends Middleware>(
        this: MiddlewareClass<MiddlewareType>,
        ...params: MiddlewareParams<MiddlewareType>
    ): BoundMiddlewareReference<MiddlewareType>
    {
        return { middlewareClass: this, params };
    }

    /**
     * Writes everything staged in this request scope's unit of work,
     * whichever repository staged it — a command called in-process has
     * a unit of work of its own, so its commit writes only what it
     * staged. A lone statement runs on its own, more in one
     * transaction, and inside a read-write transaction open on the
     * writes' connection, as a savepoint scope of it. It refuses, before
     * any SQL, what its plan shows it cannot write, writes inside a
     * read-only transaction open on their connection, and an
     * `options.events` array holding anything but an application event.
     * Once the writes stand — after the COMMIT of the transaction around
     * it, inside one — the callbacks queued with `afterCommit()` run,
     * then the domain events of the aggregates it wrote are released to
     * their listeners, then the events `options.events` declares are
     * delivered: an array, or a function called once the writes stand.
     * Outside any request scope it writes nothing, and the declared
     * events wait for the COMMIT of the transaction around it or, outside
     * any transaction, are dispatched at once; once its request scope has
     * ended, it is refused, and so it is, before any SQL, from work a
     * transaction started and did not await, once that transaction has
     * begun to settle, when the commit would write through that
     * transaction's connection, or, writing nothing, hand on callbacks or
     * events while that transaction is the innermost one the calling code
     * runs in.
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
     * loaded meanwhile by other work of the request outside it — keeps
     * the edits `work` made to it. Outside any request scope the
     * transaction still runs: the commits inside it write nothing and
     * hold the events declared on them for its COMMIT, and staging is
     * refused. Once its request scope has ended, it is refused.
     */
    protected async transactional<ResultType>(
        work: () => Promise<ResultType>,
        options?: TransactionalOptions<ResultType>
    ): Promise<ResultType>
    {
        return await UnitOfWorkGateway.transactional(work, options);
    }

    /**
     * Drops the writes staged in this request scope's unit of work, and
     * the callbacks waiting for its next commit, without writing
     * anything; the objects it loaded stay tracked. Outside any request
     * scope it does nothing; once its request scope has ended, it is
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
     * outside any request scope, where no commit would ever run it, once
     * its request scope has ended, and from work a transaction or a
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
     * first. Outside any request scope it does nothing; once its
     * request scope has ended, it is refused.
     */
    protected clear(): void
    {
        UnitOfWorkGateway.clear();
    }

    /**
     * Delivers `event` to its listeners now, resolving once every one
     * has run: the first to fail stops the dispatch, and its error is
     * rethrown. A domain event is refused, since the commit that writes
     * its aggregate releases it. With no application booted, as in a
     * unit test, no listener can exist, so nothing is delivered and
     * nothing is checked.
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
