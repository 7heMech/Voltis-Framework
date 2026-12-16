import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { UnitOfWorkUnavailableError } from "#voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { getGlobalUnitOfWorkEngine, hasGlobalUnitOfWorkEngine } from "#voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import type { CommitOptions } from "#voltis/modules/Database/Orm/Types/CommitOptions";
import type { TransactionalOptions } from "#voltis/modules/Database/Orm/Types/TransactionalOptions";
import type { TransactionHook } from "#voltis/modules/Database/Types/TransactionHook";

/**
 * The seam for the commit methods of the application's base classes:
 * `commit()`, `transactional()`, `discard()`, `afterCommit()` and
 * `clear()`, one line each on `Service`, `Handler`, `Controller`,
 * `Middleware`, `Command`, `Listener`, `Subscriber` and `Job`. Not a
 * facade — no binding, no helper, no container registration — and it
 * reaches the engine through the Database module's slot because two of
 * those bases have no wiring path: the container reads only a class's
 * own constructor, so a base's dependencies would never reach its
 * subclasses.
 *
 * Http, Console and Application are its importers, and the Database
 * module already reaches Http and Console at runtime, so its own
 * runtime imports stop at the slot accessor, the request scope and one
 * error class: anything heavier would close an import cycle.
 *
 * Outside any request scope, `discard()` and `clear()` do nothing and
 * `afterCommit()` is refused, without touching the slot. `commit()`
 * writes nothing there, and hands the events declared on it to the
 * engine, which holds them for the COMMIT of the transaction around the
 * call or, outside any transaction, dispatches them at once — every one
 * checked before any is delivered — or, with no engine bound, as in a
 * unit test that booted nothing and so has no listener, does nothing at
 * all.
 * `transactional()` reaches the engine wherever it runs, since it opens
 * a transaction.
 */
export class UnitOfWorkGateway
{
    public static readonly displayName: string = "UnitOfWorkGateway";

    public static async commit(options?: CommitOptions): Promise<void>
    {
        if (UnitOfWorkGateway.isOutsideAnyScope() && hasGlobalUnitOfWorkEngine() === false)
        {
            return;
        }

        await getGlobalUnitOfWorkEngine().commit(options);
    }

    public static async transactional<ResultType>(
        work: () => Promise<ResultType>,
        options?: TransactionalOptions<ResultType>
    ): Promise<ResultType>
    {
        return await getGlobalUnitOfWorkEngine().transactional(work, options);
    }

    public static discard(): void
    {
        if (UnitOfWorkGateway.isOutsideAnyScope())
        {
            return;
        }

        getGlobalUnitOfWorkEngine().discard();
    }

    public static afterCommit(callback: TransactionHook): void
    {
        if (UnitOfWorkGateway.isOutsideAnyScope())
        {
            throw new UnitOfWorkUnavailableError("no-scope", "afterCommit()");
        }

        getGlobalUnitOfWorkEngine().afterCommit(callback);
    }

    public static clear(): void
    {
        if (UnitOfWorkGateway.isOutsideAnyScope())
        {
            return;
        }

        getGlobalUnitOfWorkEngine().clear();
    }

    /**
     * No frame at all. A frame whose scope has ended still counts as a
     * scope, so the engine can refuse the late call.
     */
    private static isOutsideAnyScope(): boolean
    {
        return RequestScope.currentFrame() === null;
    }
}
