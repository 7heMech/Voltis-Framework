import { UnitOfWorkGateway } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkGateway";
import type { TransactionalOptions } from "@voltis/modules/Database/Orm/Types/TransactionalOptions";

/**
 * The base of an action or query handler: the application-layer class
 * that carries out one action — a state change, such as placing an
 * order — or answers one query, for a controller, a console command or
 * a job. A subclass declares its own `handle()`, typed to the action or
 * query it takes. Not an exception handler: the name is the pattern's,
 * a `PlaceOrderHandler` beside its `PlaceOrderAction`. Userland extends
 * it through the app's `shared/Application/Handlers/Handler` base.
 *
 * It declares no constructor: the container reads only a class's own
 * constructor, so a subclass declares the dependencies it needs, and
 * the methods below reach the request's unit of work through the
 * framework rather than through an injected dependency.
 */
export abstract class Handler
{
    /**
     * Writes everything this request has staged, whichever repository
     * staged it — a lone statement on its own, more in one transaction,
     * and inside a transaction you opened, as a savepoint scope of it —
     * and refuses before any SQL what it cannot write. The callbacks
     * queued with `afterCommit()` run once the writes stand, or after
     * the COMMIT of the transaction around it. Outside any request scope
     * it does nothing; once the request has ended, it is refused.
     */
    protected async commit(): Promise<void>
    {
        await UnitOfWorkGateway.commit();
    }

    /**
     * Runs `work` in a database transaction — on `options.connection`,
     * or the default connection — that commits when `work` returns and
     * rolls back when it throws. It writes nothing staged by itself:
     * staged writes reach the transaction through a `commit()` inside
     * `work`, which flushes into it, and is refused for writes on another
     * connection. `options` takes the transaction options, `retries`
     * among them, and an `afterCommit` callback that receives what `work`
     * returned and runs once, after the outermost COMMIT. Outside any
     * request scope the transaction still runs: the commits inside it do
     * nothing, and staging is refused.
     */
    protected async transactional<ResultType>(
        work: () => Promise<ResultType>,
        options?: TransactionalOptions<ResultType>
    ): Promise<ResultType>
    {
        return await UnitOfWorkGateway.transactional(work, options);
    }

    /**
     * Drops this request's staged writes, and the callbacks waiting for
     * its next commit, without writing anything; the objects it loaded
     * stay tracked. Outside any request scope it does nothing.
     */
    protected discard(): void
    {
        UnitOfWorkGateway.discard();
    }

    /**
     * Queues `callback` to run once the next `commit()` stands — after
     * the real COMMIT when a transaction surrounds it. Queued inside a
     * transaction, it is dropped if a rollback undoes the work that
     * queued it first. Refused outside any request scope, where no
     * commit would ever run it.
     */
    protected afterCommit(callback: () => void | Promise<void>): void
    {
        UnitOfWorkGateway.afterCommit(callback);
    }

    /**
     * Drops the identity map, so a loop over a large table holds only the
     * batch it is on: a row read again builds a new object, and an object
     * the loop keeps still commits as an UPDATE when staged again.
     * Refused while writes are staged — `commit()` or `discard()` them
     * first. Outside any request scope it does nothing.
     */
    protected clear(): void
    {
        UnitOfWorkGateway.clear();
    }
}
